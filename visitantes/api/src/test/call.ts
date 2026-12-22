// Chamada ao handler da Lambda nos testes de integração, com um evento do API Gateway HTTP API
// (payload 2.0) montado como o CloudFront e o portal mandariam:
// - `x-origin-verify` com o segredo de teste;
// - `origin` do portal nos métodos que alteram dados;
// - `content-type: application/json` quando há corpo;
// - cookie de sessão em `event.cookies` (no payload 2.0 o cookie não vem nos cabeçalhos).
// Qualquer cabeçalho padrão pode ser trocado, ou removido com `null`.
//
// O handler é o de handler.ts (`createHandler`), só com o log capturado em `logs` em vez de ir ao
// console. `deps` troca outras dependências (por exemplo `now`) quando o teste precisar.
//
// Uso:
//   const t = useApi();                  // banco (test/db.ts) e segredos de teste
//   const { gestor } = await seedOrg(t().admin);
//   const s = await createSession(t().admin, gestor);
//   const res = await call('GET', '/api/me', { session: s });
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll } from 'vitest';
import { allowedOriginFromEnv, ORIGIN_VERIFY_HEADER } from '../auth/origin-guard.ts';
import { SESSION_COOKIE } from '../auth/session.ts';
import { createHandler, type HandlerDeps } from '../handler.ts';
import { isStateChangingMethod, type HttpEvent } from '../http.ts';
import type { LogEntry } from '../log.ts';
import { setSecrets } from '../secrets.ts';
import { TEST_SECRETS } from './constants.ts';
import { useTestDb, type TestDb } from './db.ts';

export { TEST_SECRETS } from './constants.ts';

export type QueryValue = string | number | boolean | readonly (string | number)[] | undefined;

export type CallOptions = {
  /** Também aceita a query no próprio `path` (`/api/reports?from=...`). Arrays repetem a chave. */
  query?: Record<string, QueryValue>;
  /** Objeto vai como JSON. Texto vai como está (para testar JSON malformado). */
  body?: unknown;
  /** Somados aos padrões, que podem ser trocados ou removidos com `null`. Nomes sem diferença de maiúsculas. */
  headers?: Record<string, string | null>;
  /** Sessão de `createSession` (ou o token cru): vira o cookie `__Host-vs`. */
  session?: { token: string } | string;
  /** Outros cookies, `nome=valor`. */
  cookies?: readonly string[];
  /** Dependências do handler trocadas só nesta chamada. */
  deps?: Partial<Omit<HandlerDeps, 'logSink'>>;
};

export type CallResult<T = unknown> = {
  status: number;
  /** Nomes em minúsculas. */
  headers: Record<string, string>;
  /** Corpo como texto. */
  body: string;
  /** Corpo interpretado como JSON; `undefined` se vazio. */
  json: T;
  /** `Set-Cookie` da resposta, um por item. */
  cookies: string[];
  /** Linhas de log da requisição, já passadas por `redact`. */
  logs: LogEntry[];
};

/** Evento do API Gateway HTTP API (payload 2.0) para `method` e `path`. */
export function buildEvent(method: string, path: string, options: Omit<CallOptions, 'deps'> = {}): HttpEvent {
  const upper = method.toUpperCase();
  const [rawPath = path, inlineQuery = ''] = path.split(/\?(.*)/s, 2);
  const search = new URLSearchParams(inlineQuery);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) search.append(key, String(item));
  }
  const rawQueryString = search.toString();

  // O API Gateway decodifica a query e junta chaves repetidas com vírgula.
  const queryStringParameters: Record<string, string> = {};
  for (const [key, value] of search) {
    const previous = queryStringParameters[key];
    queryStringParameters[key] = previous === undefined ? value : `${previous},${value}`;
  }

  const body =
    options.body === undefined ? undefined : typeof options.body === 'string' ? options.body : JSON.stringify(options.body);

  const headers: Record<string, string> = {
    [ORIGIN_VERIFY_HEADER]: TEST_SECRETS.originVerify,
    'user-agent': 'vitest',
  };
  if (isStateChangingMethod(upper)) headers['origin'] = allowedOriginFromEnv();
  if (body !== undefined) headers['content-type'] = 'application/json';
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) delete headers[name.toLowerCase()];
    else headers[name.toLowerCase()] = value;
  }

  const cookies = [...(options.cookies ?? [])];
  if (options.session !== undefined) {
    const token = typeof options.session === 'string' ? options.session : options.session.token;
    cookies.push(`${SESSION_COOKIE}=${token}`);
  }

  const now = new Date();
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath,
    rawQueryString,
    ...(cookies.length > 0 ? { cookies } : {}),
    headers,
    ...(rawQueryString === '' ? {} : { queryStringParameters }),
    requestContext: {
      accountId: '000000000000',
      apiId: 'test',
      domainName: 'test.execute-api.us-east-1.amazonaws.com',
      domainPrefix: 'test',
      http: { method: upper, path: rawPath, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'vitest' },
      requestId: randomUUID(),
      routeKey: '$default',
      stage: '$default',
      time: now.toUTCString(),
      timeEpoch: now.getTime(),
    },
    ...(body === undefined ? {} : { body }),
    isBase64Encoded: false,
  };
}

/** Monta o evento, chama o handler e devolve a resposta já interpretada. */
export async function call<T = unknown>(method: string, path: string, options: CallOptions = {}): Promise<CallResult<T>> {
  const logs: LogEntry[] = [];
  const run = createHandler({ ...options.deps, logSink: (entry) => logs.push(entry) });
  const result = await run(buildEvent(method, path, options));
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(result.headers ?? {})) headers[name.toLowerCase()] = value;
  let json: unknown;
  if (result.body !== '') {
    try {
      json = JSON.parse(result.body);
    } catch {
      throw new Error(`call(${method} ${path}): resposta ${result.statusCode} não é JSON: ${result.body.slice(0, 200)}`);
    }
  }
  return { status: result.statusCode, headers, body: result.body, json: json as T, cookies: result.cookies ?? [], logs };
}

/** Valor do cookie `name` (padrão `__Host-vs`) nos `Set-Cookie` da resposta, ou `undefined`. */
export function cookieFrom(result: { cookies: readonly string[] }, name: string = SESSION_COOKIE): string | undefined {
  for (const cookie of result.cookies) {
    const pair = cookie.split(';', 1)[0] ?? '';
    const eq = pair.indexOf('=');
    if (eq > 0 && pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return undefined;
}

/** Fixa `TEST_SECRETS` com `setSecrets` no `beforeAll` e volta ao SSM no `afterAll`. */
export function useTestSecrets(): void {
  beforeAll(() => {
    setSecrets(TEST_SECRETS);
  });
  afterAll(() => {
    setSecrets(null);
  });
}

/** Hooks de um arquivo de teste de rotas: segredos de teste e banco PGlite (`useTestDb`). */
export function useApi(): () => TestDb {
  useTestSecrets();
  return useTestDb();
}
