// Erros da API e tradução para respostas HTTP (tabela "Error Handling" do design).
//
// As rotas lançam `HttpError` (ou usam os atalhos de `httpError`) com a mensagem que o usuário vê.
// `toErrorResult` faz a tradução no fim do pipeline:
// - `HttpError` → o status e a mensagem dele;
// - `ZodError` lançado por `schema.parse` → 422 "Dados inválidos." (as rotas devem preferir
//   `parseOrThrow`, que devolve a mensagem em português do primeiro campo);
// - SQLSTATE 40001 (conflito otimista do DSQL que sobrou depois das 3 tentativas do `withTx`) → 503;
// - 23505 (unicidade) → 409 com a mensagem de nome duplicado;
// - 22P02 (texto que não converte, como um uuid malformado) → 404, a mesma resposta de id inexistente;
// - qualquer outra coisa → 500 "Erro interno. Tente novamente.", sem pilha nem detalhe na resposta.
import { parseInput } from '@visitantes/shared/validation';
import type { Decision } from '@visitantes/shared/policy';
import { isOptimisticConflict } from './db/retry.ts';
import { errorJson, type HttpResult } from './http.ts';

/** Mensagens da tabela de erros do design. */
export const ERROR_MESSAGES = {
  unauthorized: 'Sua sessão expirou. Entre novamente.',
  loginInvalid: 'E-mail ou senha inválidos',
  tooManyAttempts: 'Muitas tentativas. Tente novamente em 15 minutos.',
  inviteLinkInvalid: 'Este link não é mais válido. Peça um novo convite.',
  resetLinkInvalid: 'Este link não é mais válido. Peça uma nova redefinição.',
  originDenied: 'Acesso negado',
  forbidden: 'Você não tem permissão para executar esta ação.',
  notFound: 'Não encontrado',
  duplicateName: 'Já existe um workflow, etapa ou tag com este nome',
  gestorRequired: 'A organização precisa de pelo menos um gestor ativo.',
  workflowArchived: 'Este workflow está arquivado',
  workflowWithoutStages: 'Este workflow ainda não tem etapas',
  busy: 'O sistema está ocupado. Tente de novo.',
  inviteNotSent: "Usuário criado, mas o convite não foi enviado. Use 'Reenviar convite'.",
  internal: 'Erro interno. Tente novamente.',
  // Gestão de usuários (9.1), fora da tabela do design: e-mail repetido (Req. 4.2) e reenvio de convite
  emailInUse: 'Este e-mail já está em uso.',
  inviteNotPending: 'O convite só pode ser reenviado para usuários com convite pendente.',
  inviteResendFailed: 'O convite não foi enviado. Tente de novo em alguns minutos.',
  // Visitantes (11.1), fora da tabela do design: referências do corpo que não valem (422)
  invalidStage: 'Etapa inválida',
  invalidResponsible: 'Escolha como Responsável um usuário ativo da organização.',
  invalidTag: 'Uma das tags escolhidas não existe mais.',
  // Fora da tabela do design: casos do protocolo HTTP
  methodNotAllowed: 'Método não permitido',
  unsupportedMediaType: 'Envie os dados em JSON (Content-Type: application/json).',
  invalidJson: 'Dados inválidos: envie um objeto JSON.',
  notImplemented: 'Esta função ainda não está disponível.',
} as const;

/** Erro com status e mensagem pública (em português). */
export class HttpError extends Error {
  readonly status: number;
  /** Texto que vai no corpo da resposta. */
  readonly publicMessage: string;
  /** Campo inválido, nos erros de validação. */
  readonly field: string | null;
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    status: number,
    publicMessage: string,
    options: { field?: string | null; headers?: Record<string, string>; cause?: unknown } = {},
  ) {
    super(publicMessage, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'HttpError';
    this.status = status;
    this.publicMessage = publicMessage;
    this.field = options.field ?? null;
    this.headers = options.headers ?? {};
  }
}

/** Atalhos para os erros da tabela do design. */
export const httpError = {
  unauthorized: () => new HttpError(401, ERROR_MESSAGES.unauthorized),
  /** Falha de login: a mesma resposta para e-mail desconhecido, senha errada e conta sem acesso (Req. 3.2). */
  loginInvalid: () => new HttpError(401, ERROR_MESSAGES.loginInvalid),
  originDenied: () => new HttpError(403, ERROR_MESSAGES.originDenied),
  forbidden: () => new HttpError(403, ERROR_MESSAGES.forbidden),
  notFound: () => new HttpError(404, ERROR_MESSAGES.notFound),
  methodNotAllowed: (allow: readonly string[]) =>
    new HttpError(405, ERROR_MESSAGES.methodNotAllowed, { headers: { allow: allow.join(', ') } }),
  conflict: (message: string) => new HttpError(409, message),
  gone: (message: string) => new HttpError(410, message),
  unsupportedMediaType: () => new HttpError(415, ERROR_MESSAGES.unsupportedMediaType),
  invalidJson: () => new HttpError(400, ERROR_MESSAGES.invalidJson),
  validation: (message: string, field: string | null = null) => new HttpError(422, message, { field }),
  tooManyRequests: (message: string = ERROR_MESSAGES.tooManyAttempts) => new HttpError(429, message),
  notImplemented: () => new HttpError(501, ERROR_MESSAGES.notImplemented),
  badGateway: (message: string) => new HttpError(502, message),
  busy: () => new HttpError(503, ERROR_MESSAGES.busy),
} as const;

/** Esquema aceito por `parseOrThrow` (o mesmo tipo que `parseInput` do `shared` recebe). */
type Schema = Parameters<typeof parseInput>[0];
/** Saída do esquema depois da validação. */
type Parsed<S extends Schema> = Extract<ReturnType<typeof parseInput<S>>, { ok: true }>['data'];

/**
 * Valida com um esquema do `shared` e devolve os dados, ou lança 422 com a mensagem em português do
 * primeiro campo inválido (Req. 16.2).
 */
export function parseOrThrow<S extends Schema>(schema: S, input: unknown): Parsed<S> {
  const result = parseInput(schema, input);
  if (!result.ok) throw httpError.validation(result.message, result.field);
  return result.data;
}

/**
 * Resultado de `authorize` do `shared/policy.ts` como erro: `not_found` → 404 e `forbidden` → 403.
 * `allow` não lança.
 */
export function assertAllowed(decision: Decision): void {
  if (decision === 'not_found') throw httpError.notFound();
  if (decision === 'forbidden') throw httpError.forbidden();
}

export type ErrorTranslation = {
  result: HttpResult;
  /** `true` quando virou 500: o pipeline registra o erro no log (já passado por `redact`). */
  unexpected: boolean;
};

/** Traduz qualquer erro em resposta, sem expor detalhes internos. */
export function toErrorResult(error: unknown): ErrorTranslation {
  if (error instanceof HttpError) {
    return {
      result: errorJson(error.status, error.publicMessage, { field: error.field, headers: { ...error.headers } }),
      unexpected: false,
    };
  }
  if (isZodError(error)) {
    return { result: errorJson(422, 'Dados inválidos.'), unexpected: false };
  }
  if (isOptimisticConflict(error)) {
    return { result: errorJson(503, ERROR_MESSAGES.busy, { headers: { 'retry-after': '1' } }), unexpected: false };
  }
  const code = sqlState(error);
  if (code === '23505') return { result: errorJson(409, ERROR_MESSAGES.duplicateName), unexpected: false };
  if (code === '22P02') return { result: errorJson(404, ERROR_MESSAGES.notFound), unexpected: false };
  return { result: errorJson(500, ERROR_MESSAGES.internal), unexpected: true };
}

function isZodError(error: unknown): boolean {
  // Sem importar `zod` aqui (ele é dependência do `shared`): o ZodError tem nome e lista de issues.
  return error instanceof Error && error.name === 'ZodError' && Array.isArray((error as { issues?: unknown }).issues);
}

/** SQLSTATE de um erro do servidor (pg e PGlite preenchem `code` e `severity`). */
function sqlState(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  return typeof code === 'string' && typeof severity === 'string' ? code : undefined;
}
