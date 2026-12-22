// Logs estruturados da API (Req. 16.3).
//
// Cada requisição gera uma linha JSON com requestId, método, rota, status, duração e, quando há
// sessão, userId e orgId. O corpo, a query string e os cabeçalhos da requisição nunca entram no log.
// Tudo o que vai para o log passa por `redact()`, que mascara os valores das chaves sensíveis.
// Erros inesperados entram resumidos por `errorSummary()`, que descarta campos do pg com dados da
// linha (`detail`, `where`) e mascara e-mails e números longos da mensagem e da pilha.

export const REDACTED = '[REDACTED]';

/**
 * Trechos que tornam uma chave sensível. A chave é comparada em minúsculas e só com letras e dígitos,
 * então `password_hash`, `newPassword`, `Set-Cookie`, `x-origin-verify`, `session_id` e `emailKey`
 * contam. A regra é conservadora: na dúvida, o valor some.
 */
export const SENSITIVE_KEY_FRAGMENTS = [
  'password',
  'passwd',
  'senha',
  'token',
  'cookie',
  'session',
  'secret',
  'pepper',
  'authorization',
  'originverify',
  'phone',
  'telefone',
  'email',
  'address',
  'endereco',
  'body',
] as const;

/** `true` se o valor da chave deve ser mascarado. */
export function isSensitiveKey(key: string): boolean {
  const compact = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SENSITIVE_KEY_FRAGMENTS.some((fragment) => compact.includes(fragment));
}

const MAX_DEPTH = 20;

/**
 * Cópia de `value` em que o valor de toda chave sensível (em qualquer nível, inclusive dentro de
 * listas) vira `[REDACTED]`. As demais chaves ficam como estavam. Não altera a entrada.
 * - `Error` vira o resumo de `errorSummary`;
 * - `Date` vira texto ISO; `bigint` vira texto; funções e símbolos somem;
 * - referência circular vira `[Circular]` e aninhamento acima de 20 níveis vira `[Truncated]`.
 */
export function redact(value: unknown): unknown {
  return walk(value, new WeakSet(), 0);
}

function walk(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'undefined':
      return value;
    case 'bigint':
      return value.toString();
    case 'function':
    case 'symbol':
      return undefined;
  }
  const obj = value as object;
  if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? null : obj.toISOString();
  if (seen.has(obj)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Truncated]';
  seen.add(obj);
  try {
    if (obj instanceof Error) return walk(errorSummary(obj), seen, depth + 1);
    if (Array.isArray(obj)) return obj.map((item) => walk(item, seen, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(obj)) {
      out[key] = isSensitiveKey(key) ? REDACTED : walk(child, seen, depth + 1);
    }
    return out;
  } finally {
    seen.delete(obj);
  }
}

const EMAIL_IN_TEXT = /[^\s@"'<>()[\]{},;:/=&?]+@[^\s@"'<>()[\]{},;:/=&?]+\.[^\s@"'<>()[\]{},;:/=&?]+/g;
/** 8 dígitos ou mais, com ou sem separadores de telefone no meio. */
const NUMBER_IN_TEXT = /\+?\(?\d(?:[\s().-]*\d){7,}/g;

/** Mascara e-mails e sequências longas de dígitos (telefones) num texto livre. */
export function scrubText(text: string): string {
  return text.replace(EMAIL_IN_TEXT, '[email]').replace(NUMBER_IN_TEXT, '[número]');
}

/**
 * Resumo seguro de um erro para o log: nome, SQLSTATE e campos de catálogo do pg, mais mensagem e
 * pilha mascaradas por `scrubText`. Não inclui `detail`, `where` nem `hint`, que podem trazer
 * valores da linha (por exemplo, `Key (email_key)=(...) already exists`).
 */
export function errorSummary(error: unknown, depth = 0): Record<string, unknown> {
  if (!(error instanceof Error)) return { name: 'NonError', type: typeof error };
  const e = error as Error & Record<string, unknown>;
  const summary: Record<string, unknown> = { name: String(e.name), message: scrubText(String(e.message)) };
  for (const field of ['code', 'severity', 'constraint', 'table', 'column', 'routine'] as const) {
    const v = e[field];
    if (typeof v === 'string') summary[field] = v;
  }
  if (typeof e.stack === 'string') summary['stack'] = scrubText(e.stack);
  // Corrente de causas limitada, para não seguir um ciclo
  if (e.cause !== undefined && depth < 3) summary['cause'] = errorSummary(e.cause, depth + 1);
  return summary;
}

export type LogLevel = 'info' | 'warn' | 'error';
export type LogEntry = Record<string, unknown> & { level: LogLevel; msg: string };
/** Destino das linhas de log. Recebe a entrada já passada por `redact`. */
export type LogSink = (entry: LogEntry) => void;

/** Padrão: uma linha JSON no stdout (info) ou stderr (warn e error), que a Lambda manda ao CloudWatch. */
export const consoleSink: LogSink = (entry) => {
  const line = JSON.stringify(entry);
  if (entry.level === 'info') console.log(line);
  else console.error(line);
};

export type Logger = {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
};

/** Logger que passa toda entrada por `redact` antes de entregar ao destino. */
export function createLogger(sink: LogSink = consoleSink, base: Record<string, unknown> = {}): Logger {
  const emit = (level: LogLevel, msg: string, fields: Record<string, unknown> = {}) => {
    const entry = redact({ ...base, ...fields, level, msg }) as LogEntry;
    try {
      sink(entry);
    } catch {
      // Falha ao escrever log nunca derruba a requisição.
    }
  };
  return {
    info: (msg, fields) => emit('info', msg, fields),
    warn: (msg, fields) => emit('warn', msg, fields),
    error: (msg, fields) => emit('error', msg, fields),
  };
}
