import { describe, expect, it } from 'vitest';
import {
  THROTTLE_BLOCK_MS,
  THROTTLE_WINDOW_MS,
  emptyThrottleState,
  isBlocked,
  registerAttempt,
  type ThrottleState,
} from './throttle';

const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

/** Aplica as tentativas em ordem a partir do estado vazio. */
function run(attempts: Array<[at: number, success: boolean]>, start: ThrottleState = emptyThrottleState()) {
  return attempts.reduce((s, [at, ok]) => registerAttempt(s, at, ok), start);
}
const fail = (at: number): [number, boolean] => [at, false];
const ok = (at: number): [number, boolean] => [at, true];

describe('registerAttempt e isBlocked', () => {
  it('usa janela e bloqueio de 15 minutos', () => {
    expect(THROTTLE_WINDOW_MS).toBe(15 * MIN);
    expect(THROTTLE_BLOCK_MS).toBe(15 * MIN);
  });

  it('não bloqueia com 4 falhas e bloqueia na 5ª, por 15 min a partir dela', () => {
    const four = run([0, 1, 2, 3].map((m) => fail(T0 + m * MIN)));
    expect(isBlocked(four, T0 + 3 * MIN)).toBe(false);

    const fifthAt = T0 + 4 * MIN;
    const five = registerAttempt(four, fifthAt, false);
    expect(five.blockedUntil).toBe(fifthAt + 15 * MIN);
    expect(isBlocked(five, fifthAt)).toBe(true);
    expect(isBlocked(five, fifthAt + 15 * MIN - 1)).toBe(true);
    expect(isBlocked(five, fifthAt + 15 * MIN)).toBe(false);
  });

  it('conta 5 falhas só se a 5ª vier menos de 15 min depois da 1ª', () => {
    const justInside = run([0, 1, 2, 3].map((m) => fail(T0 + m * MIN)).concat([fail(T0 + 15 * MIN - 1)]));
    expect(isBlocked(justInside, T0 + 15 * MIN - 1)).toBe(true);

    const exactly15 = run([0, 1, 2, 3].map((m) => fail(T0 + m * MIN)).concat([fail(T0 + 15 * MIN)]));
    expect(isBlocked(exactly15, T0 + 15 * MIN)).toBe(false);
    expect(exactly15.failures).toEqual([1, 2, 3, 15].map((m) => T0 + m * MIN));
  });

  it('um sucesso zera as falhas', () => {
    const state = run([fail(T0), fail(T0 + 1), fail(T0 + 2), fail(T0 + 3), ok(T0 + 4), fail(T0 + 5)]);
    expect(state.failures).toEqual([T0 + 5]);
    expect(isBlocked(state, T0 + 5)).toBe(false);
  });

  it('sucesso durante o bloqueio zera as falhas mas mantém o bloqueio', () => {
    const blocked = run([0, 1, 2, 3, 4].map((m) => fail(T0 + m * MIN)));
    const after = registerAttempt(blocked, T0 + 5 * MIN, true);
    expect(after).toEqual({ failures: [], blockedUntil: T0 + 19 * MIN });
    expect(isBlocked(after, T0 + 19 * MIN - 1)).toBe(true);
    expect(isBlocked(after, T0 + 19 * MIN)).toBe(false);
  });

  it('falha registrada durante o bloqueio que é a 5ª seguida em 15 min estende o bloqueio', () => {
    const extended = run([0, 1, 2, 3, 4, 5].map((m) => fail(T0 + m * MIN)));
    expect(extended.blockedUntil).toBe(T0 + 20 * MIN);
  });

  it('recomeça a contagem depois que o bloqueio acaba', () => {
    const blocked = run([0, 1, 2, 3, 4].map((m) => fail(T0 + m * MIN)));
    const next = registerAttempt(blocked, T0 + 19 * MIN, false);
    expect(next).toEqual({ failures: [T0 + 19 * MIN], blockedUntil: null });
  });

  it('não altera o estado recebido e descarta valores inválidos guardados', () => {
    const state: ThrottleState = { failures: [T0, Number.NaN], blockedUntil: null };
    const next = registerAttempt(state, T0 + MIN, false);
    expect(state).toEqual({ failures: [T0, Number.NaN], blockedUntil: null });
    expect(next.failures).toEqual([T0, T0 + MIN]);
  });

  it('lança RangeError para instante inválido', () => {
    expect(() => isBlocked(emptyThrottleState(), Number.NaN)).toThrow(RangeError);
    expect(() => registerAttempt(emptyThrottleState(), Number.POSITIVE_INFINITY, false)).toThrow(RangeError);
  });
});
