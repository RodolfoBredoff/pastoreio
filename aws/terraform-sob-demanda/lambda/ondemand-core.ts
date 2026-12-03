/**
 * Núcleo da Lambda "sob demanda" (sem dependência de AWS SDK, para ser testável).
 *
 * Papéis:
 *  1. Página "acordando" (GET /__pg/waking): exibida pelo CloudFront quando o origin está fora do ar.
 *  2. Ligar a EC2 (POST /__pg/wake) e informar o estado (GET /__pg/status).
 *  3. Manter o registro DNS do origin (pg-origin.skillia.click) coerente com o estado da EC2:
 *     aponta para o IP público enquanto ela roda e para um IP "sumidouro" (SINK_IP) quando ela para.
 *     O registro NUNCA é apagado: a zona tem TTL negativo de 900 s (SOA), então um NXDOMAIN ficaria em
 *     cache por até 15 minutos depois do boot. Com o sumidouro a resposta é sempre positiva (TTL 30 s),
 *     o CloudFront expira a conexão em segundos (504 -> página "acordando") e o nome nunca aponta
 *     para um IP que a AWS possa ter entregue a outro cliente.
 *
 * Nenhuma resposta de erro usa 502/503/504: o CloudFront trocaria o corpo pela própria página "acordando".
 */

export type InstanceState = 'pending' | 'running' | 'stopping' | 'stopped' | 'shutting-down' | 'terminated' | string;

export interface InstanceInfo {
  state: InstanceState;
  publicIp: string | null;
}

export interface DnsRecord {
  value: string;
  ttl: number;
}

export interface Deps {
  describeInstance(): Promise<InstanceInfo>;
  startInstance(): Promise<void>;
  getRecord(name: string): Promise<DnsRecord | null>;
  upsertRecord(name: string, ip: string, ttl: number): Promise<void>;
  log(entry: Record<string, unknown>): void;
}

/**
 * IP para onde o registro aponta com a EC2 parada: faixa de documentação RFC 5737 (192.0.2.0/24),
 * que não é roteada na internet. A conexão não completa e o CloudFront responde 504.
 */
export const SINK_IP = '192.0.2.1';

export interface Config {
  recordName: string;
  recordTtl: number;
}

export interface HttpRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
}

export interface HttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

/** Estados em que a máquina não atende e o registro DNS não deve existir. */
const DOWN_STATES = new Set(['stopping', 'stopped', 'shutting-down', 'terminated']);

export type DnsAction = 'none' | 'upsert' | 'sink';

/**
 * Deixa o DNS coerente com o estado da EC2. Idempotente: chamar várias vezes é seguro.
 * `pending` não mexe (o IP público ainda pode não existir) e o registro, se não existir, é criado já
 * com o sumidouro quando a máquina está parada, para o nome sempre resolver.
 */
export async function reconcileDns(deps: Deps, cfg: Config, info: InstanceInfo): Promise<DnsAction> {
  const current = await deps.getRecord(cfg.recordName);

  if (info.state === 'running' && info.publicIp) {
    if (current && current.value === info.publicIp) return 'none';
    await deps.upsertRecord(cfg.recordName, info.publicIp, cfg.recordTtl);
    deps.log({ event: 'dns-upsert', ip: info.publicIp, previous: current?.value ?? null });
    return 'upsert';
  }

  if (DOWN_STATES.has(info.state)) {
    if (current && current.value === SINK_IP) return 'none';
    await deps.upsertRecord(cfg.recordName, SINK_IP, cfg.recordTtl);
    deps.log({ event: 'dns-sink', state: info.state, previous: current?.value ?? null });
    return 'sink';
  }

  return 'none';
}

/** Evento do EventBridge "EC2 Instance State-change Notification". */
export interface Ec2StateEvent {
  source: string;
  'detail-type': string;
  detail: { 'instance-id'?: string; state?: string };
}

export function isEc2StateEvent(event: unknown): event is Ec2StateEvent {
  const e = event as Partial<Ec2StateEvent> | null;
  return !!e && e.source === 'aws.ec2' && e['detail-type'] === 'EC2 Instance State-change Notification' && !!e.detail;
}

/**
 * Reage à mudança de estado. Não confia na ordem dos eventos: sempre consulta o estado real
 * e reconcilia (os eventos 'stopping' e 'stopped' chegam quase juntos).
 */
export async function handleEc2Event(
  deps: Deps,
  cfg: Config,
  instanceId: string,
  event: Ec2StateEvent
): Promise<{ handled: boolean; action: DnsAction }> {
  if (event.detail['instance-id'] !== instanceId) return { handled: false, action: 'none' };
  const info = await deps.describeInstance();
  const action = await reconcileDns(deps, cfg, info);
  return { handled: true, action };
}

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

function json(statusCode: number, body: unknown): HttpResponse {
  return { statusCode, headers: JSON_HEADERS, body: JSON.stringify(body) };
}

/** Cabeçalho exigido para ligar a EC2: exige preflight de CORS, então outro site não consegue disparar. */
export const WAKE_HEADER = 'x-pg-wake';

export async function handleHttp(deps: Deps, cfg: Config, req: HttpRequest): Promise<HttpResponse> {
  const method = req.method.toUpperCase();
  const path = req.path.replace(/\/+$/, '') || '/';

  if (method === 'GET' && path === '/__pg/waking') {
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      body: renderWakingPage(),
    };
  }

  if (method === 'GET' && path === '/__pg/status') {
    const info = await deps.describeInstance();
    // Autocorreção: se algum evento foi perdido, o acompanhamento da página conserta o DNS
    await reconcileDns(deps, cfg, info).catch((e) => deps.log({ event: 'reconcile-error', error: String(e) }));
    return json(200, { state: info.state });
  }

  if (method === 'POST' && path === '/__pg/wake') {
    if (req.headers[WAKE_HEADER] !== '1') return json(403, { ok: false, error: 'forbidden' });
    const info = await deps.describeInstance();
    if (info.state === 'stopped') {
      try {
        await deps.startInstance();
        deps.log({ event: 'start-instance' });
        return json(202, { ok: true, state: 'pending' });
      } catch (e) {
        deps.log({ event: 'start-error', error: String(e) });
        // 409 (e não 5xx) para o CloudFront não trocar o corpo pela página "acordando"
        return json(409, { ok: false, state: info.state, error: 'start-failed' });
      }
    }
    // pending/running: nada a fazer. stopping: o cliente repete até poder ligar.
    return json(200, { ok: true, state: info.state });
  }

  return json(404, { ok: false, error: 'not-found' });
}

/**
 * Página "acordando". Contém o marcador <!--pg-waking--> que o app (components/system/wake-on-demand)
 * usa para distingui-la de um erro comum. O JavaScript só roda em navegador de verdade, então robôs
 * e varreduras que apenas leem o HTML não ligam a máquina.
 */
export function renderWakingPage(): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Pastoreio · Ligando o servidor</title>
<style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f7f5;color:#1b3a2d}
  main{max-width:26rem;padding:2rem;text-align:center}
  h1{font-size:1.35rem;margin:0 0 .5rem}
  p{margin:.4rem 0;line-height:1.45}
  .bar{height:6px;background:#d6e4dc;border-radius:3px;overflow:hidden;margin:1.2rem 0}
  .bar i{display:block;height:100%;width:35%;background:#2d6a4f;border-radius:3px;animation:m 1.4s ease-in-out infinite}
  @keyframes m{0%{margin-left:-35%}100%{margin-left:100%}}
  small{color:#4a6b5c}
  button{margin-top:1rem;padding:.6rem 1.1rem;border:0;border-radius:.4rem;background:#2d6a4f;color:#fff;font-size:1rem;cursor:pointer}
  [hidden]{display:none}
</style>
</head>
<body>
<!--pg-waking-->
<main>
  <h1>Ligando o servidor…</h1>
  <p id="msg">O servidor fica desligado quando ninguém está usando. Estamos ligando agora.</p>
  <div class="bar" aria-hidden="true"><i></i></div>
  <p><small>Costuma levar de 1 a 3 minutos. Esta página abre o app sozinha quando estiver pronto.</small></p>
  <button id="retry" hidden>Tentar de novo</button>
</main>
<script>
(function () {
  var msg = document.getElementById('msg');
  var retry = document.getElementById('retry');
  var started = Date.now();
  var timer = null;
  function setMsg(t) { msg.textContent = t; }
  function post() {
    return fetch('/__pg/wake', { method: 'POST', headers: { 'X-PG-Wake': '1' } }).then(function (r) { return r.json(); }).catch(function () { return null; });
  }
  function status() {
    return fetch('/__pg/status', { cache: 'no-store' }).then(function (r) { return r.json(); }).catch(function () { return null; });
  }
  function ready() {
    return fetch('/api/health', { cache: 'no-store' }).then(function (r) {
      var type = r.headers.get('content-type') || '';
      return r.ok && type.indexOf('application/json') !== -1;
    }).catch(function () { return false; });
  }
  function tick() {
    status().then(function (s) {
      var state = s && s.state;
      if (state === 'stopped' || state === 'stopping') {
        setMsg(state === 'stopping' ? 'Terminando o desligamento anterior para ligar em seguida…' : 'Ligando o servidor…');
        return post();
      }
      if (state === 'pending') { setMsg('Iniciando a máquina…'); return; }
      if (state === 'running') {
        setMsg('Máquina ligada. Iniciando o aplicativo…');
        return ready().then(function (ok) { if (ok) { clearInterval(timer); location.reload(); } });
      }
    }).then(function () {
      if (Date.now() - started > 8 * 60 * 1000) {
        setMsg('Está demorando mais que o normal. Você pode tentar de novo.');
        retry.hidden = false;
      }
    });
  }
  retry.addEventListener('click', function () { location.reload(); });
  post().then(tick);
  timer = setInterval(tick, 4000);
})();
</script>
</body>
</html>`;
}
