// Ponto de entrada da Lambda (API Gateway HTTP API, payload 2.0). Handler: `handler.handler`.
//
// Pipeline de cada requisição, nesta ordem (design, "Pipeline de cada requisição"):
//  1. requestId: o do API Gateway (`requestContext.requestId`) ou um UUID novo; volta em `x-request-id`.
//  2. originGuard: `X-Origin-Verify` igual ao segredo do SSM e, nos métodos que alteram dados, `Origin`
//     igual ao portal. Se falhar: 403 "Acesso negado", antes de rota, sessão ou banco (Req. 1.5).
//  3. Métodos que alteram dados com corpo exigem `Content-Type: application/json`: senão 415.
//  4. Rota: 404 se o caminho não existe; 405 (com `Allow`) se existe com outro método.
//  5. Sessão: toda rota fora de `PUBLIC_ROUTES` exige sessão válida; senão 401 (Req. 16.1).
//  6. Corpo JSON interpretado (400 se malformado) e handler da rota, que valida com os esquemas do
//     `shared` (422 com mensagem em português, Req. 16.2), aplica `authorize` e grava com `withTx`.
//  7. Erros viram resposta pela tabela de errors.ts; erro inesperado vira 500 genérico e vai ao log
//     resumido por `errorSummary`. Uma linha de log por requisição, passada por `redact` (Req. 16.3).
import { randomUUID } from 'node:crypto';
import { allowedOriginFromEnv, originGuard, ORIGIN_VERIFY_HEADER } from './auth/origin-guard.ts';
import {
  authenticate as authenticateSession,
  SESSION_COOKIE,
  type Authentication,
  type AuthSession,
} from './auth/session.ts';
import { getDb } from './db/client.ts';
import { httpError, toErrorResult } from './errors.ts';
import {
  isJsonContentType,
  isStateChangingMethod,
  normalizeHeaders,
  rawBody,
  requestCookies,
  type HttpEvent,
  type HttpResult,
} from './http.ts';
import { consoleSink, createLogger, errorSummary, scrubText, type Logger, type LogSink } from './log.ts';
import { isPublicRoute, matchRoute, PUBLIC_ROUTES, ROUTES, type Route, type RouteKey } from './router.ts';
import { getSecrets, type Secrets } from './secrets.ts';

export type { HttpEvent, HttpResult } from './http.ts';

export type AuthenticateFn = (input: {
  cookies: readonly string[];
  secrets: Secrets;
  now: number;
  log: Logger;
}) => Promise<Authentication | null>;

export type HandlerDeps = {
  routes: readonly Route[];
  publicRoutes: readonly RouteKey[];
  getSecrets: () => Promise<Secrets>;
  /** Lido a cada requisição. Padrão: `ALLOWED_ORIGIN` ou a origem de produção. */
  allowedOrigin: () => string;
  authenticate: AuthenticateFn;
  logSink: LogSink;
  now: () => number;
};

/** Sessão pelo cookie `__Host-vs`, procurada no banco de `getDb()` (auth/session.ts). */
export const defaultAuthenticate: AuthenticateFn = ({ cookies, secrets, now, log }) =>
  authenticateSession({
    cookies,
    pepper: secrets.sessionPepper,
    db: getDb,
    now,
    onRefreshError: (error) => log.warn('sessão: last_seen_at não foi atualizado', { error: errorSummary(error) }),
  });

const DEFAULT_DEPS: HandlerDeps = {
  routes: ROUTES,
  publicRoutes: PUBLIC_ROUTES,
  getSecrets,
  allowedOrigin: () => allowedOriginFromEnv(),
  authenticate: defaultAuthenticate,
  logSink: consoleSink,
  now: Date.now,
};

/** Id do API Gateway, se tiver formato seguro para log; senão um UUID novo. */
const REQUEST_ID = /^[A-Za-z0-9=_.:-]{1,100}$/;

/** Monta o handler. Os testes trocam rotas, segredos, autenticação, log e relógio. */
export function createHandler(overrides: Partial<HandlerDeps> = {}): (event: HttpEvent) => Promise<HttpResult> {
  const deps: HandlerDeps = { ...DEFAULT_DEPS, ...overrides };

  return async (event: HttpEvent): Promise<HttpResult> => {
    const startedAt = deps.now();
    const given = event?.requestContext?.requestId;
    const requestId = typeof given === 'string' && REQUEST_ID.test(given) ? given : randomUUID();
    const method = String(event?.requestContext?.http?.method ?? '').toUpperCase();
    const path = typeof event?.rawPath === 'string' ? event.rawPath : '';
    const log = createLogger(deps.logSink, { requestId });
    const state: { route: string | null; auth: Authentication | null } = { route: null, auth: null };

    let result: HttpResult;
    try {
      result = await runPipeline(event, { deps, requestId, method, path, log, state, startedAt });
    } catch (error) {
      const translated = toErrorResult(error);
      if (translated.unexpected) log.error('erro inesperado', { method, route: state.route, error: errorSummary(error) });
      result = translated.result;
    }

    result = { ...result, headers: { ...result.headers, 'x-request-id': requestId } };
    const renewed = state.auth?.setCookie;
    if (renewed !== undefined && !setsSessionCookie(result)) {
      result = { ...result, cookies: [...(result.cookies ?? []), renewed] };
    }

    const actor = state.auth?.session.actor;
    log.info('request', {
      method,
      route: state.route,
      // Caminho só quando nenhuma rota casou (404), mascarado e curto: pode ter qualquer coisa.
      ...(state.route === null ? { path: scrubText(path).slice(0, 200) } : {}),
      status: result.statusCode,
      durationMs: Math.max(0, deps.now() - startedAt),
      ...(actor ? { userId: actor.userId, orgId: actor.orgId } : {}),
    });
    return result;
  };
}

type PipelineInput = {
  deps: HandlerDeps;
  requestId: string;
  method: string;
  path: string;
  log: Logger;
  state: { route: string | null; auth: Authentication | null };
  startedAt: number;
};

async function runPipeline(event: HttpEvent, input: PipelineInput): Promise<HttpResult> {
  const { deps, method, path, log, state } = input;
  const headers = normalizeHeaders(event?.headers);

  // 2. Guarda de origem, antes de qualquer outra coisa
  const secrets = await deps.getSecrets();
  if (!originGuard({ method, headers }, { secret: secrets.originVerify, allowedOrigin: deps.allowedOrigin() })) {
    throw httpError.originDenied();
  }

  // 3. Content-Type nos métodos que alteram dados
  const changesData = isStateChangingMethod(method);
  const text = changesData ? rawBody(event) : undefined;
  if (text !== undefined && !isJsonContentType(headers['content-type'])) throw httpError.unsupportedMediaType();

  // 4. Rota
  const match = matchRoute(deps.routes, method, path);
  if (match.kind === 'not_found') throw httpError.notFound();
  if (match.kind === 'method_not_allowed') throw httpError.methodNotAllowed(match.allow);
  const { route, params } = match;
  state.route = route.path;

  // 5. Sessão
  let auth: AuthSession | null = null;
  if (!isPublicRoute(route, deps.publicRoutes)) {
    state.auth = await deps.authenticate({ cookies: requestCookies(event, headers), secrets, now: input.startedAt, log });
    if (state.auth === null) throw httpError.unauthorized();
    auth = state.auth.session;
  }

  // 6. Corpo e handler
  let body: unknown = undefined;
  if (text !== undefined) {
    try {
      body = JSON.parse(text);
    } catch {
      throw httpError.invalidJson();
    }
  }
  return route.handler({
    requestId: input.requestId,
    method: route.method,
    route: route.path,
    path,
    params,
    query: new URLSearchParams(event.rawQueryString ?? ''),
    headers: withoutPrivateHeaders(headers),
    body,
    auth,
    now: input.startedAt,
    log,
  });
}

/** O segredo da origem e os cookies não chegam aos handlers das rotas. */
function withoutPrivateHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name !== ORIGIN_VERIFY_HEADER && name !== 'cookie') out[name] = value;
  }
  return out;
}

/** `true` se a resposta já mexe no cookie de sessão (login, logout): a renovação não sobrescreve. */
function setsSessionCookie(result: HttpResult): boolean {
  return (result.cookies ?? []).some((c) => c.trimStart().startsWith(`${SESSION_COOKIE}=`));
}

/** Handler da Lambda. */
export const handler: (event: HttpEvent) => Promise<HttpResult> = createHandler();
