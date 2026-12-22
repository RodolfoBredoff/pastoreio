import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveResponsible } from './policy';
import type { Actor, Role } from './policy';

// Ids no formato real (uuid) e strings quaisquer, para não depender do formato.
const idArb = fc.oneof(fc.uuid(), fc.string({ minLength: 1, maxLength: 40 }));

const actorArb = (role: Role): fc.Arbitrary<Actor> =>
  fc.record({ userId: idArb, orgId: idArb, role: fc.constant(role) });

/** Responsável pedido: vazio (null ou ausente), o próprio ator, outro usuário ou uma string qualquer. */
const requestedArb = (actor: Actor): fc.Arbitrary<string | null | undefined> =>
  fc.oneof(
    fc.constant(null),
    fc.constant(undefined),
    fc.constant(actor.userId),
    idArb.filter((id) => id !== actor.userId),
    fc.string({ maxLength: 40 }),
  );

const withRequested = (role: Role) =>
  actorArb(role).chain((actor) => fc.tuple(fc.constant(actor), requestedArb(actor)));

describe('resolveResponsible (propriedade)', () => {
  // Feature: visitantes-app, Property 4: Responsável forçado para o Acolhedor
  // **Validates: Requirements 6.7**
  it('devolve o id do Acolhedor para qualquer Responsável pedido; para o Gestor, exatamente o pedido', async () => {
    await fc.assert(
      fc.property(withRequested('acolhedor'), ([actor, requested]) => {
        expect(resolveResponsible(actor, requested)).toBe(actor.userId);
      }),
      { numRuns: 200 },
    );

    await fc.assert(
      fc.property(withRequested('gestor'), ([actor, requested]) => {
        expect(resolveResponsible(actor, requested)).toBe(requested === undefined ? null : requested);
      }),
      { numRuns: 200 },
    );
  });
});
