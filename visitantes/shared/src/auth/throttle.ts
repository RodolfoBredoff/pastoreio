// Bloqueio de login por tentativas (Req. 3.3). Funções puras; a API guarda o estado em
// `login_throttle` (uma linha por `email_key`) e passa `now = Date.now()`.
//
// Regra: na 5ª falha seguida (sem sucesso entre elas) dentro de 15 min, o e-mail fica
// bloqueado por 15 min contados a partir dessa 5ª falha. Um sucesso zera as falhas.
//
// Limites (intervalos semiabertos, iguais à Property 6 do design):
// - Uma falha em `f` ainda conta em `now` se `now - f < 15 min`. Com exatamente 15 min,
//   ela já saiu da janela. Logo, 5 falhas bloqueiam se `quinta - primeira < 15 min`.
// - O bloqueio vale enquanto `now < blockedUntil`, com `blockedUntil = quinta falha + 15 min`.
//   Com exatamente 15 min depois da 5ª falha, o e-mail já está liberado.
//
// Uso na API: chamar `isBlocked` antes de conferir a senha. Se estiver bloqueado, responder
// 429 sem conferir a senha e sem chamar `registerAttempt` (a tentativa não conta, nem como
// falha nem como sucesso). Senão, conferir a senha e chamar `registerAttempt` com o
// resultado. A 5ª falha em si recebe 401; o bloqueio vale a partir da tentativa seguinte.
//
// Se `registerAttempt` for chamado com o e-mail bloqueado, a mesma regra é aplicada sem
// exceção: uma falha que seja a 5ª seguida dentro de 15 min estende o bloqueio, e um
// sucesso zera as falhas mas não encerra o bloqueio em curso. O bloqueio só acaba pelo tempo.

const MINUTE_MS = 60 * 1000;

/** Janela em que as falhas são contadas. */
export const THROTTLE_WINDOW_MS = 15 * MINUTE_MS;
/** Quantidade de falhas seguidas, dentro da janela, que causa o bloqueio. */
export const THROTTLE_MAX_FAILURES = 5;
/** Duração do bloqueio, a partir da falha que o causou. */
export const THROTTLE_BLOCK_MS = 15 * MINUTE_MS;

export type ThrottleState = {
  /** Instantes (epoch ms) das falhas desde o último sucesso que ainda estão na janela. */
  failures: readonly number[];
  /** Fim do bloqueio (epoch ms, exclusivo), ou `null` se não há bloqueio. */
  blockedUntil: number | null;
};

/** Estado de um e-mail sem tentativas registradas. */
export function emptyThrottleState(): ThrottleState {
  return { failures: [], blockedUntil: null };
}

function assertTime(now: number): void {
  if (!Number.isFinite(now)) throw new RangeError('Instante inválido');
}

/** Falhas que ainda contam em `now` (descarta valores que não são números finitos). */
function failuresInWindow(failures: readonly number[], now: number): number[] {
  return failures.filter((f) => Number.isFinite(f) && now - f < THROTTLE_WINDOW_MS);
}

/** `true` enquanto `now < blockedUntil`. Lança `RangeError` se `now` não for finito. */
export function isBlocked(state: ThrottleState, now: number): boolean {
  assertTime(now);
  return state.blockedUntil !== null && now < state.blockedUntil;
}

/**
 * Registra o resultado de uma tentativa de login feita em `now` e devolve o novo estado,
 * sem alterar `state`. Espera `now` não decrescente entre chamadas do mesmo e-mail.
 *
 * - Sucesso: zera as falhas. Um bloqueio ainda em curso é mantido.
 * - Falha: guarda `now` junto com as falhas que ainda estão na janela. Se forem 5 ou mais,
 *   bloqueia até `now + 15 min` (nunca encurta um bloqueio já existente).
 * - Um `blockedUntil` que já passou vira `null`.
 *
 * Lança `RangeError` se `now` não for finito.
 */
export function registerAttempt(state: ThrottleState, now: number, success: boolean): ThrottleState {
  const blockedUntil = isBlocked(state, now) ? state.blockedUntil : null;
  if (success) return { failures: [], blockedUntil };

  const failures = [...failuresInWindow(state.failures, now), now];
  if (failures.length < THROTTLE_MAX_FAILURES) return { failures, blockedUntil };

  const until = now + THROTTLE_BLOCK_MS;
  return { failures, blockedUntil: blockedUntil === null ? until : Math.max(blockedUntil, until) };
}
