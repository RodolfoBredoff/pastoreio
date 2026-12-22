// Validade de convites, links de redefinição e sessões (Req. 3.5, 3.6, 3.9). Funções puras;
// a API passa os instantes do banco convertidos para epoch ms e `now = Date.now()`.
//
// Limites (iguais à Property 7 do design): os prazos são inclusivos.
// - Token: válido se nunca foi usado e `now - createdAt <= prazo` (7 dias para convite,
//   1 hora para redefinição). Com exatamente o prazo, ainda vale; 1 ms depois, não.
// - Sessão: válida se não foi revogada e `now - lastSeenAt <= 7 dias`. Com exatamente
//   7 dias sem atividade, ainda vale; 1 ms depois, não.
//
// Um `createdAt` ou `lastSeenAt` um pouco à frente de `now` (relógio do banco adiantado em
// relação ao da Lambda) dá idade negativa e conta como dentro do prazo. Um instante gravado
// que não é número finito torna o token ou a sessão inválido.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type TokenKind = 'invite' | 'reset';

/** Prazo do convite (Req. 3.5). */
export const INVITE_TTL_MS = 7 * DAY_MS;
/** Prazo do link de redefinição de senha (Req. 3.6). */
export const RESET_TTL_MS = HOUR_MS;
/** Prazo por tipo de token. A API usa o mesmo valor para gravar `expires_at`. */
export const TOKEN_TTL_MS: Readonly<Record<TokenKind, number>> = {
  invite: INVITE_TTL_MS,
  reset: RESET_TTL_MS,
};
/** Tempo máximo sem atividade antes de a sessão expirar (Req. 3.9). */
export const SESSION_IDLE_TIMEOUT_MS = 7 * DAY_MS;

function assertTime(now: number): void {
  if (!Number.isFinite(now)) throw new RangeError('Instante inválido');
}

/**
 * `true` se o token não foi usado (uso único) e está dentro do prazo do seu tipo.
 * Lança `RangeError` se `now` não for finito.
 */
export function tokenIsValid(
  t: { createdAt: number; usedAt: number | null; kind: TokenKind },
  now: number,
): boolean {
  assertTime(now);
  if (t.usedAt !== null) return false;
  if (!Number.isFinite(t.createdAt)) return false;
  return now - t.createdAt <= TOKEN_TTL_MS[t.kind];
}

/**
 * `true` se a sessão não foi revogada e teve atividade nos últimos 7 dias.
 * Lança `RangeError` se `now` não for finito.
 */
export function sessionIsValid(s: { lastSeenAt: number; revokedAt: number | null }, now: number): boolean {
  assertTime(now);
  if (s.revokedAt !== null) return false;
  if (!Number.isFinite(s.lastSeenAt)) return false;
  return now - s.lastSeenAt <= SESSION_IDLE_TIMEOUT_MS;
}
