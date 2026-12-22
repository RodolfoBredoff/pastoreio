// Tipos do API Gateway HTTP API (payload 2.0) e helpers de requisição e resposta.
//
// Os tipos são locais, sem `@types/aws-lambda`: só o que a API usa, com os demais campos do payload
// declarados como opcionais para que um evento real (ou montado em teste) seja aceito como está.
// O API Gateway entrega os nomes de cabeçalho em minúsculas e os cookies em `cookies`; os helpers
// daqui não dependem disso, para que eventos montados à mão funcionem igual.

/** Evento do API Gateway HTTP API, payload 2.0. */
export type HttpEvent = {
  version?: string;
  routeKey?: string;
  /** Caminho sem query string e sem decodificar, por exemplo `/api/visitors/123`. */
  rawPath: string;
  rawQueryString?: string;
  /** No payload 2.0 os cookies vêm aqui, um `nome=valor` por item, e não no cabeçalho `cookie`. */
  cookies?: string[];
  headers?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined>;
  pathParameters?: Record<string, string | undefined>;
  stageVariables?: Record<string, string | undefined>;
  requestContext: {
    accountId?: string;
    apiId?: string;
    domainName?: string;
    domainPrefix?: string;
    http: { method: string; path?: string; protocol?: string; sourceIp?: string; userAgent?: string };
    requestId?: string;
    routeKey?: string;
    stage?: string;
    time?: string;
    timeEpoch?: number;
    authentication?: unknown;
    authorizer?: unknown;
  };
  body?: string;
  isBase64Encoded?: boolean;
};

/** Resposta da Lambda no payload 2.0. `Set-Cookie` vai em `cookies`, um por item. */
export type HttpResult = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  cookies?: string[];
  isBase64Encoded?: boolean;
};

/** Cabeçalhos com nome em minúsculas. */
export type Headers = Readonly<Record<string, string>>;

/** Métodos que não alteram dados. Qualquer outro (POST, PUT, PATCH, DELETE e desconhecidos) altera. */
const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** `true` para POST, PUT, PATCH, DELETE e qualquer método fora de GET, HEAD e OPTIONS. */
export function isStateChangingMethod(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

/**
 * Nomes em minúsculas. Se o mesmo cabeçalho aparecer com grafias diferentes, os valores são juntados
 * com ", ", como manda a RFC 9110 para cabeçalhos repetidos. Valores `undefined` são ignorados.
 */
export function normalizeHeaders(headers: Record<string, string | undefined> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (headers === undefined || headers === null) return out;
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== 'string') continue;
    const key = name.toLowerCase();
    const previous = out[key];
    out[key] = previous === undefined ? value : `${previous}, ${value}`;
  }
  return out;
}

/** Corpo da requisição como texto (decodifica base64 se for o caso). `undefined` se vazio ou ausente. */
export function rawBody(event: HttpEvent): string | undefined {
  const body = event.body;
  if (typeof body !== 'string' || body.length === 0) return undefined;
  const text = event.isBase64Encoded === true ? Buffer.from(body, 'base64').toString('utf8') : body;
  return text.length === 0 ? undefined : text;
}

/**
 * `true` se o tipo de mídia é `application/json`, com ou sem parâmetros (`; charset=utf-8`).
 * Maiúsculas e espaços em volta não importam. `application/*+json` e `text/json` não contam.
 */
export function isJsonContentType(value: string | undefined): boolean {
  if (value === undefined) return false;
  const mediaType = value.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

/** Cookies da requisição: os de `event.cookies` e, se houver, os do cabeçalho `cookie`. */
export function requestCookies(event: HttpEvent, headers: Headers): string[] {
  const fromEvent = Array.isArray(event.cookies) ? event.cookies : [];
  const fromHeader = headers['cookie']?.split(';') ?? [];
  return [...fromEvent, ...fromHeader].map((c) => c.trim()).filter((c) => c.length > 0);
}

/** Valor do primeiro cookie com esse nome, sem decodificar. */
export function cookieValue(cookies: readonly string[], name: string): string | undefined {
  for (const cookie of cookies) {
    const eq = cookie.indexOf('=');
    if (eq <= 0) continue;
    if (cookie.slice(0, eq).trim() === name) return cookie.slice(eq + 1).trim();
  }
  return undefined;
}

const BASE_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
} as const;

/** Resposta JSON sem cache. */
export function json(statusCode: number, data: unknown, headers: Record<string, string> = {}): HttpResult {
  return { statusCode, headers: { ...BASE_HEADERS, ...headers }, body: JSON.stringify(data) };
}

/** Resposta de erro no formato da API: `{"error": "<mensagem em português>"}`, mais `field` em erros de campo. */
export function errorJson(
  statusCode: number,
  message: string,
  extra: { field?: string | null; headers?: Record<string, string> } = {},
): HttpResult {
  const body = extra.field ? { error: message, field: extra.field } : { error: message };
  return json(statusCode, body, extra.headers);
}

/** 204 sem corpo. */
export function noContent(headers: Record<string, string> = {}): HttpResult {
  return { statusCode: 204, headers: { 'cache-control': 'no-store', ...headers }, body: '' };
}
