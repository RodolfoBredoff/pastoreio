/**
 * Rastreia a última requisição de USUÁRIO que chegou ao servidor Node.
 *
 * Serve ao desligamento por ociosidade da EC2 (scripts/pastoreio-idle-check.sh): a máquina só
 * desliga quando passou o tempo configurado sem nenhuma requisição de usuário.
 *
 * Como funciona: instrumentation.ts chama installActivityTracker() uma vez, na subida do servidor.
 * Ele intercepta o evento 'request' do http.Server (antes do roteamento do Next), então cobre
 * páginas, rotas de API e arquivos estáticos sem depender de middleware.
 *
 * O que NÃO conta como atividade (senão a máquina nunca desligaria):
 *  - /api/health (healthcheck do Docker, a cada 30 s)
 *  - /api/cron/* (timers do systemd: alertas, sincronização do buffer)
 *  - /api/internal/* (o próprio verificador de ociosidade)
 *
 * O estado fica em globalThis (Symbol.for) para ser compartilhado entre o servidor e as rotas,
 * que o Next empacota separadamente.
 */
import http from 'node:http';

const STATE_KEY = Symbol.for('pastoreio.activity-tracker');

export interface ActivityState {
  installed: boolean;
  startedAt: number;
  lastUserRequestAt: number | null;
  userRequests: number;
}

/** Caminhos exatos e prefixos que nunca contam como atividade de usuário. */
const IGNORED_EXACT = ['/api/health'];
const IGNORED_PREFIXES = ['/api/cron/', '/api/internal/'];

/** Decide se uma requisição (pela URL) representa um usuário usando o app. */
export function isUserRequest(url: string | undefined | null): boolean {
  if (!url) return false;
  const path = url.split('?')[0].split('#')[0];
  if (IGNORED_EXACT.includes(path)) return false;
  return !IGNORED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function getState(): ActivityState {
  const g = globalThis as unknown as Record<symbol, ActivityState | undefined>;
  if (!g[STATE_KEY]) {
    g[STATE_KEY] = { installed: false, startedAt: Date.now(), lastUserRequestAt: null, userRequests: 0 };
  }
  return g[STATE_KEY] as ActivityState;
}

/** Registra uma requisição (exportado para testes). */
export function recordRequest(url: string | undefined | null, now: number = Date.now()): void {
  if (!isUserRequest(url)) return;
  const state = getState();
  state.lastUserRequestAt = now;
  state.userRequests += 1;
}

/** Instala o interceptador. Seguro chamar mais de uma vez. */
export function installActivityTracker(): void {
  const state = getState();
  if (state.installed) return;
  state.installed = true;

  const originalEmit = http.Server.prototype.emit;
  http.Server.prototype.emit = function patchedEmit(this: http.Server, event: string | symbol, ...args: unknown[]) {
    if (event === 'request') {
      const req = args[0] as http.IncomingMessage | undefined;
      try {
        recordRequest(req?.url);
      } catch {
        // Rastrear nunca pode afetar o atendimento da requisição
      }
    }
    return (originalEmit as (...a: unknown[]) => boolean).call(this, event, ...args);
  } as typeof http.Server.prototype.emit;
}

export interface ActivitySnapshot {
  installed: boolean;
  uptimeSeconds: number;
  /** Segundos desde a última requisição de usuário (ou desde a subida do servidor, se ainda não houve) */
  idleSeconds: number;
  lastUserRequestAt: string | null;
  userRequests: number;
}

export function getActivitySnapshot(now: number = Date.now()): ActivitySnapshot {
  const state = getState();
  const reference = state.lastUserRequestAt ?? state.startedAt;
  return {
    installed: state.installed,
    uptimeSeconds: Math.max(0, Math.floor((now - state.startedAt) / 1000)),
    idleSeconds: Math.max(0, Math.floor((now - reference) / 1000)),
    lastUserRequestAt: state.lastUserRequestAt ? new Date(state.lastUserRequestAt).toISOString() : null,
    userRequests: state.userRequests,
  };
}
