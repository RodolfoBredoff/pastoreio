/**
 * Detecção de "servidor desligado" no navegador (EC2 sob demanda).
 *
 * Quando a EC2 está desligada, o CloudFront responde 503 com a página "acordando"
 * (servida pela Lambda /__pg/waking), que contém o marcador abaixo. Chamadas `fetch` do app
 * que recebem essa página em vez de JSON precisam: (1) pedir para ligar a máquina e
 * (2) falhar com uma mensagem clara em JSON, que os componentes já exibem (`data.error`).
 */

/** Marcador presente no HTML da página "acordando" (ver aws/terraform-sob-demanda/lambda). */
export const WAKING_MARKER = 'pg-waking';

export const WAKING_MESSAGE =
  'O servidor estava desligado por inatividade e está ligando agora. Aguarde 1 a 3 minutos e tente novamente.';

export const WAKE_EVENT = 'pg:waking';

/** A resposta é a página "acordando" do CloudFront (e não um erro do app)? */
export async function isWakingResponse(res: Response): Promise<boolean> {
  if (res.status !== 503) return false;
  const type = res.headers.get('content-type') ?? '';
  if (!type.includes('text/html')) return false;
  try {
    const text = await res.clone().text();
    return text.includes(`<!--${WAKING_MARKER}-->`);
  } catch {
    return false;
  }
}

/** Resposta JSON sintética devolvida ao código do app no lugar do HTML. */
export function wakingJsonResponse(): Response {
  return new Response(JSON.stringify({ error: WAKING_MESSAGE, waking: true }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Só intercepta chamadas do próprio app (mesma origem). */
export function isSameOriginRequest(input: RequestInfo | URL, origin: string): boolean {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    return new URL(raw, origin).origin === origin;
  } catch {
    return false;
  }
}

/**
 * Instala o interceptador de fetch (uma vez). Retorna a função que o desfaz.
 * `onWaking` é chamado quando o servidor está desligado; `requestWake` pede para ligar.
 */
export function installWakeInterceptor(opts: {
  win: Window & typeof globalThis;
  onWaking: () => void;
  requestWake: () => void;
}): () => void {
  const { win } = opts;
  const originalFetch = win.fetch.bind(win);
  const wrapped: typeof fetch = async (input, init) => {
    const res = await originalFetch(input, init);
    if (res.status === 503 && isSameOriginRequest(input, win.location.origin) && (await isWakingResponse(res))) {
      opts.requestWake();
      opts.onWaking();
      return wakingJsonResponse();
    }
    return res;
  };
  win.fetch = wrapped;
  return () => {
    win.fetch = originalFetch;
  };
}
