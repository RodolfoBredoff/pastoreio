import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ACTIONS, authorize } from './policy';
import type { Action, Actor, NoteRef, OrgRef, Resource, Role, VisitorRef } from './policy';

// Poucos ids de usuário, para que Responsável, criador e autor coincidam com o ator com
// frequência. Assim o teste cobre o caso em que o ator "é dono" do recurso na outra Organização.
const userIdArb = fc.constantFrom('u1', 'u2', 'u3');
const nullableUserIdArb = fc.option(userIdArb, { nil: null });

// Organizações com nomes fixos, uuids e textos quaisquer (inclusive vazio).
const orgIdArb = fc.oneof(fc.constantFrom('org-a', 'org-b'), fc.uuid(), fc.string({ maxLength: 10 }));

const roleArb = fc.constantFrom<Role>('gestor', 'acolhedor');
const actionArb = fc.constantFrom<Action>(...ACTIONS);

const actorArb = (orgId: string): fc.Arbitrary<Actor> =>
  fc.record({ userId: userIdArb, orgId: fc.constant(orgId), role: roleArb });

const visitorRefArb = (orgId: string): fc.Arbitrary<VisitorRef> =>
  fc.record({ orgId: fc.constant(orgId), responsibleId: nullableUserIdArb, createdBy: nullableUserIdArb });

const noteRefArb = (orgId: string): fc.Arbitrary<NoteRef> =>
  fc.record({ orgId: fc.constant(orgId), authorId: nullableUserIdArb });

const orgRefArb = (orgId: string): fc.Arbitrary<OrgRef> => fc.constant({ orgId });

const resourceArb = (orgId: string): fc.Arbitrary<Resource> =>
  fc.oneof(visitorRefArb(orgId), noteRefArb(orgId), orgRefArb(orgId));

// Ator e recurso sempre em Organizações diferentes.
const crossOrgCaseArb = fc
  .tuple(orgIdArb, orgIdArb)
  .filter(([actorOrgId, resourceOrgId]) => actorOrgId !== resourceOrgId)
  .chain(([actorOrgId, resourceOrgId]) =>
    fc.record({
      actor: actorArb(actorOrgId),
      action: actionArb,
      resource: resourceArb(resourceOrgId),
    }),
  );

describe('authorize: isolamento entre organizações', () => {
  // Feature: visitantes-app, Property 2: Isolamento entre organizações
  // **Validates: Requirements 2.3, 2.4, 9.5**
  it('devolve not_found para qualquer ator, ação e recurso de outra Organização', async () => {
    await fc.assert(
      fc.property(crossOrgCaseArb, ({ actor, action, resource }) => {
        expect(authorize(actor, action, resource)).toBe('not_found');
      }),
      { numRuns: 200 },
    );
  });
});
