import { describe, expect, it } from 'vitest';
import {
  INVITE_TTL_MS,
  RESET_TTL_MS,
  SESSION_IDLE_TIMEOUT_MS,
  TOKEN_TTL_MS,
  sessionIsValid,
  tokenIsValid,
} from './tokens';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

describe('constantes', () => {
  it('convite de 7 dias, redefinição de 1 hora e sessão de 7 dias', () => {
    expect(INVITE_TTL_MS).toBe(7 * DAY);
    expect(RESET_TTL_MS).toBe(HOUR);
    expect(TOKEN_TTL_MS).toEqual({ invite: 7 * DAY, reset: HOUR });
    expect(SESSION_IDLE_TIMEOUT_MS).toBe(7 * DAY);
  });
});

describe('tokenIsValid', () => {
  const invite = { createdAt: T0, usedAt: null, kind: 'invite' } as const;
  const reset = { createdAt: T0, usedAt: null, kind: 'reset' } as const;

  it('convite vale até 7 dias, inclusive', () => {
    expect(tokenIsValid(invite, T0)).toBe(true);
    expect(tokenIsValid(invite, T0 + 7 * DAY)).toBe(true);
    expect(tokenIsValid(invite, T0 + 7 * DAY + 1)).toBe(false);
  });

  it('redefinição vale até 1 hora, inclusive', () => {
    expect(tokenIsValid(reset, T0 + HOUR)).toBe(true);
    expect(tokenIsValid(reset, T0 + HOUR + 1)).toBe(false);
    expect(tokenIsValid(invite, T0 + 2 * HOUR)).toBe(true);
  });

  it('token usado nunca vale', () => {
    expect(tokenIsValid({ ...invite, usedAt: T0 }, T0)).toBe(false);
    expect(tokenIsValid({ ...reset, usedAt: T0 + 1 }, T0)).toBe(false);
  });

  it('criação um pouco à frente de now vale; criação inválida não vale', () => {
    expect(tokenIsValid(reset, T0 - 1000)).toBe(true);
    expect(tokenIsValid({ ...invite, createdAt: Number.NaN }, T0)).toBe(false);
  });

  it('criação infinita (+Infinity ou -Infinity) não vale', () => {
    for (const kind of ['invite', 'reset'] as const) {
      expect(tokenIsValid({ createdAt: Number.POSITIVE_INFINITY, usedAt: null, kind }, T0)).toBe(false);
      expect(tokenIsValid({ createdAt: Number.NEGATIVE_INFINITY, usedAt: null, kind }, T0)).toBe(false);
    }
  });

  it('lança RangeError para instante inválido', () => {
    expect(() => tokenIsValid(invite, Number.NaN)).toThrow(RangeError);
  });
});

describe('sessionIsValid', () => {
  const session = { lastSeenAt: T0, revokedAt: null };

  it('vale até 7 dias sem atividade, inclusive', () => {
    expect(sessionIsValid(session, T0)).toBe(true);
    expect(sessionIsValid(session, T0 + 7 * DAY)).toBe(true);
    expect(sessionIsValid(session, T0 + 7 * DAY + 1)).toBe(false);
  });

  it('sessão revogada nunca vale', () => {
    expect(sessionIsValid({ ...session, revokedAt: T0 }, T0)).toBe(false);
    expect(sessionIsValid({ lastSeenAt: T0, revokedAt: T0 + DAY }, T0)).toBe(false);
  });

  it('atividade inválida não vale e instante inválido lança RangeError', () => {
    expect(sessionIsValid({ lastSeenAt: Number.NaN, revokedAt: null }, T0)).toBe(false);
    expect(() => sessionIsValid(session, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('atividade infinita (+Infinity ou -Infinity) não vale', () => {
    expect(sessionIsValid({ lastSeenAt: Number.POSITIVE_INFINITY, revokedAt: null }, T0)).toBe(false);
    expect(sessionIsValid({ lastSeenAt: Number.NEGATIVE_INFINITY, revokedAt: null }, T0)).toBe(false);
  });
});
