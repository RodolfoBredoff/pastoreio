// Cliente HTTP do portal para a API_Visitantes (mesma origem, `/api/...`).
//
// - JSON na ida e na volta. Métodos que alteram dados sempre levam `Content-Type: application/json`
//   (a API responde 415 a corpo sem esse tipo).
// - Cookie de sessão `__Host-vs` vai sozinho (`credentials: 'same-origin'`); o portal nunca lê o cookie.
// - Erros viram `ApiError` com `status`, `message` em português (o `error` do corpo, formato da tabela
//   de erros do design) e `field` nos erros de validação (422).
// - 401 avisa o handler de sessão expirada, que leva a `/login?voltar=<rota atual>`. Não avisa em
//   `/api/me` (o AuthContext trata o 401 da carga inicial), em `/api/auth/*` (o login responde 401 para
//   senha errada) nem quando o usuário já está numa página de autenticação.
//
// Uso: `api.get<Board>('/api/workflows/1/board')`, `api.post('/api/visitors/1/move', { stage_id })`,
// `api.get('/api/reports', { query: { tag_ids: ['a', 'b'] } })`.
import { isAuthPath, loginUrl } from './auth-paths';

export const MESSAGES = {
  network: 'Não foi possível conectar ao servidor. Verifique sua conexão e tente de novo.',
  busy: 'O sistema está ocupado. Tente de novo.',
  unauthorized: 'Sua sessão expirou. Entre novamente.',
  forbidden: 'Você não tem permissão para executar esta ação.',
  notFound: 'Não encontrado',
  tooManyRequests: 'Muitas solicitações. Aguarde um pouco e tente de novo.',
  internal: 'Erro interno. Tente novamente.',
  invalidResponse: 'Resposta inválida do servidor.',
  generic: 'Não foi possível concluir a operação.',
} as const;

/** Erro de uma chamada à API. `status` é 0 quando não houve resposta (rede, DNS, CORS). */
export class ApiError extends Error {
  readonly status: number;
  /** Campo inválido nos erros 422, quando a API informa. */
  readonly field: string | null;

  constructor(status: number, message: string, field: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.field = field;
  }
}

/** Mensagem para mostrar ao usuário a partir de qualquer erro. */
export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : MESSAGES.generic;
}

export type QueryValue = string | number | boolean | null | undefined | readonly (string | number)[];

export type RequestOptions = {
  /** Vira a query string. `null` e `undefined` são omitidos; arrays repetem a chave. */
  query?: Record<string, QueryValue>;
  /** Objeto enviado como JSON. */
  body?: unknown;
  signal?: AbortSignal;
  /** `false` desliga o aviso de sessão expirada neste pedido (o 401 continua virando `ApiError`). */
  redirectOn401?: boolean;
};

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Recebe o caminho atual (sem o fragmento `#`, que pode ter token) para onde voltar depois do login. */
export type UnauthorizedHandler = (voltar: string) => void;

const defaultUnauthorizedHandler: UnauthorizedHandler = (voltar) => {
  window.location.assign(loginUrl(voltar));
};

let unauthorizedHandler: UnauthorizedHandler = defaultUnauthorizedHandler;

/**
 * Troca o que acontece num 401 (o AuthProvider registra o dele para navegar sem recarregar a página).
 * Devolve a função que restaura o padrão, que recarrega em `/login?voltar=`.
 */
export function setUnauthorizedHandler(handler: UnauthorizedHandler): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = defaultUnauthorizedHandler;
  };
}

/** Rotas da API em que um 401 não é sessão expirada. */
function isSessionProbe(path: string): boolean {
  return path === '/api/me' || path.startsWith('/api/auth/');
}

function buildUrl(path: string, query: RequestOptions['query']): string {
  if (!path.startsWith('/api/')) throw new Error(`Caminho da API deve começar com /api/: ${path}`);
  if (query === undefined) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, String(item));
    } else {
      params.append(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${path}${path.includes('?') ? '&' : '?'}${qs}` : path;
}

/** Cancelamento pelo `signal` do chamador: repassado como está, sem virar `ApiError`. */
function isAbort(error: unknown): boolean {
  // Pelo nome, e não por `instanceof DOMException`: o jsdom e o Node têm classes diferentes.
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

/** Mensagem padrão quando o corpo do erro não traz `error` (por exemplo, erro do CloudFront ou do API Gateway). */
function fallbackMessage(status: number): string {
  if (status === 401) return MESSAGES.unauthorized;
  if (status === 403) return MESSAGES.forbidden;
  if (status === 404) return MESSAGES.notFound;
  if (status === 429) return MESSAGES.tooManyRequests;
  if (status >= 500) return MESSAGES.internal;
  return MESSAGES.generic;
}

function errorFromBody(status: number, body: unknown): ApiError {
  // 503 é o conflito otimista que sobrou depois das tentativas da API, ou limite do API Gateway.
  if (status === 503) return new ApiError(status, MESSAGES.busy);
  if (typeof body === 'object' && body !== null) {
    const { error, field } = body as { error?: unknown; field?: unknown };
    if (typeof error === 'string' && error.trim() !== '') {
      return new ApiError(status, error, typeof field === 'string' && field !== '' ? field : null);
    }
  }
  return new ApiError(status, fallbackMessage(status));
}

const INVALID = Symbol('invalid');

/** Lê o corpo como JSON. `undefined` se vazio; `INVALID` se não for JSON (por exemplo, HTML de erro). */
async function readBody(res: Response): Promise<unknown> {
  if (res.status === 204 || res.status === 205) return undefined;
  const text = await res.text();
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return INVALID;
  }
}

/** Chamada genérica. Resolve com o JSON da resposta (`undefined` em 204) ou rejeita com `ApiError`. */
export async function request<T = unknown>(method: Method, path: string, options: RequestOptions = {}): Promise<T> {
  const url = buildUrl(path, options.query);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') headers['Content-Type'] = 'application/json';
  const init: RequestInit = { method, headers, credentials: 'same-origin' };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  if (options.signal !== undefined) init.signal = options.signal;

  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ApiError(0, MESSAGES.network);
  }

  let body: unknown;
  try {
    body = await readBody(res);
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ApiError(0, MESSAGES.network);
  }

  if (!res.ok) {
    const error = errorFromBody(res.status, body === INVALID ? undefined : body);
    if (res.status === 401 && options.redirectOn401 !== false && !isSessionProbe(path)) {
      const { pathname, search } = window.location;
      if (!isAuthPath(pathname)) unauthorizedHandler(`${pathname}${search}`);
    }
    throw error;
  }
  if (body === INVALID) throw new ApiError(res.status, MESSAGES.invalidResponse);
  return body as T;
}

type Options = Omit<RequestOptions, 'body'>;

export const api = {
  get: <T = unknown>(path: string, options?: Options) => request<T>('GET', path, options),
  post: <T = unknown>(path: string, body?: unknown, options?: Options) => request<T>('POST', path, { ...options, body }),
  put: <T = unknown>(path: string, body?: unknown, options?: Options) => request<T>('PUT', path, { ...options, body }),
  patch: <T = unknown>(path: string, body?: unknown, options?: Options) => request<T>('PATCH', path, { ...options, body }),
  delete: <T = unknown>(path: string, options?: Options) => request<T>('DELETE', path, options),
};
