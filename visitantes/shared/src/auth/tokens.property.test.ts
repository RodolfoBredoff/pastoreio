import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { sessionIsValid, tokenIsValid, type TokenKind } from './tokens';

// Prazos escritos a partir dos requisitos, sem usar as constantes de tokens.ts, para que
// uma constante errada faça a propriedade falhar.
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const EXPECTED_TOKEN_TTL: Readonly<Record<TokenKind, number>> = {
  invite: 7 * DAY, // Req. 3.5
  reset: 1 * HOUR, // Req. 3.6
};
const EXPECTED_SESSION_IDLE = 7 * DAY; // Req. 3.9

const nowArb = fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2040, 0, 1) });
const kindArb = fc.constantFrom<TokenKind>('invite', 'reset');

/**
 * Idade (`now` menos o instante gravado) em ms: a 1 ms de um limite (antes, no limite ou
 * depois), qualquer idade até 30 dias, ou negativa (relógio do banco adiantado).
 * Os limites de 7 dias e de 1 hora entram nos dois tipos de token e na sessão: um convite
 * com 1 h + 1 ms ainda vale e uma redefinição com 7 dias não vale, o que pega prazos trocados.
 */
const ageArb = fc.oneof(
  {
    arbitrary: fc
      .tuple(fc.constantFrom(0, HOUR, 7 * DAY), fc.constantFrom(-1, 0, 1))
      .map(([limit, delta]) => limit + delta),
    weight: 3,
  },
  { arbitrary: fc.integer({ min: 0, max: 30 * DAY }), weight: 2 },
  { arbitrary: fc.integer({ min: -10 * MIN, max: 0 }), weight: 1 },
);

/** Instante de uso ou de revogação: nulo em metade dos casos; inclui 0, que é falsy. */
const markArb: fc.Arbitrary<number | null> = fc.oneof(
  { arbitrary: fc.constant(null), weight: 3 },
  { arbitrary: fc.constant(0), weight: 1 },
  { arbitrary: nowArb, weight: 2 },
);

describe('Property 7: Validade de convites, redefinições e sessões', () => {
  // Feature: visitantes-app, Property 7: Validade de convites, redefinições e sessões
  // **Validates: Requirements 3.5, 3.6**
  it('tokenIsValid é verdadeiro sse o token não foi usado e a idade não passa do prazo do tipo', async () => {
    await fc.assert(
      fc.property(nowArb, ageArb, kindArb, markArb, (now, age, kind, usedAt) => {
        const expected = usedAt === null && age <= EXPECTED_TOKEN_TTL[kind];
        expect(tokenIsValid({ createdAt: now - age, usedAt, kind }, now)).toBe(expected);
      }),
      { numRuns: 500 },
    );
  });

  // Feature: visitantes-app, Property 7: Validade de convites, redefinições e sessões
  // **Validates: Requirements 3.9**
  it('sessionIsValid é verdadeiro sse a sessão não foi revogada e now - lastSeenAt não passa de 7 dias', async () => {
    await fc.assert(
      fc.property(nowArb, ageArb, markArb, (now, age, revokedAt) => {
        const expected = revokedAt === null && age <= EXPECTED_SESSION_IDLE;
        expect(sessionIsValid({ lastSeenAt: now - age, revokedAt }, now)).toBe(expected);
      }),
      { numRuns: 500 },
    );
  });
});
