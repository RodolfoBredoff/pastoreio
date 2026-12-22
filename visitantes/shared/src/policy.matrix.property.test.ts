import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { authorize } from './policy';
import type { Action, Actor, Decision, ManagerAction, Resource, Role, VisitorAction } from './policy';

// Tabela de referência da Property 3, escrita à mão a partir dos requisitos.
// Não usa nenhuma regra de policy.ts: de lá vêm só os tipos e a função testada.

/** Relação do ator com o visitante. */
type VisitorRelation =
  | 'responsavelECriador' // Responsável é o ator, e foi ele quem criou
  | 'responsavelNaoCriador' // Responsável é o ator, criador é outro usuário ou foi removido
  | 'naoResponsavel'; // Responsável é outro usuário ou está vazio (criador qualquer, inclusive o ator)

/** Relação do ator com a nota. */
type NoteRelation =
  | 'autor' // o ator escreveu a nota
  | 'naoAutor' // outro usuário escreveu a nota
  | 'autorRemovido'; // o autor foi removido (authorId null)

/** Ações de gestão só dependem da Organização (com ou sem recurso). */
type OrgRelation = 'organizacao';

type Relation = VisitorRelation | NoteRelation | OrgRelation;

type Row<R extends Relation> = Readonly<Record<R, Decision>>;

/** Uma linha por ação; as colunas dependem do tipo da ação. */
type RoleTable = {
  readonly [A in Action]: A extends VisitorAction
    ? Row<VisitorRelation>
    : A extends ManagerAction
      ? Row<OrgRelation>
      : Row<NoteRelation>;
};

/** Perfil × ação × relação → decisão esperada, sempre na mesma Organização do ator. */
const REFERENCE: Readonly<Record<Role, RoleTable>> = {
  gestor: {
    // 9.1: o Gestor vê e altera qualquer visitante da Organização.
    'visitor.read': { responsavelECriador: 'allow', responsavelNaoCriador: 'allow', naoResponsavel: 'allow' },
    'visitor.move': { responsavelECriador: 'allow', responsavelNaoCriador: 'allow', naoResponsavel: 'allow' },
    'visitor.annotate': { responsavelECriador: 'allow', responsavelNaoCriador: 'allow', naoResponsavel: 'allow' },
    'visitor.edit': { responsavelECriador: 'allow', responsavelNaoCriador: 'allow', naoResponsavel: 'allow' },
    'visitor.changeResponsible': {
      responsavelECriador: 'allow',
      responsavelNaoCriador: 'allow',
      naoResponsavel: 'allow',
    },
    'visitor.delete': { responsavelECriador: 'allow', responsavelNaoCriador: 'allow', naoResponsavel: 'allow' },
    // 4.7, 5.13, 8.7, 12.15 e 13.5 só proíbem estas ações ao Acolhedor.
    'workflow.configure': { organizacao: 'allow' },
    'tag.manage': { organizacao: 'allow' },
    'user.manage': { organizacao: 'allow' },
    'import.run': { organizacao: 'allow' },
    'report.filterByResponsible': { organizacao: 'allow' },
    // 11.4: quem não é o autor recebe forbidden, e isso inclui o Gestor.
    'note.edit': { autor: 'allow', naoAutor: 'forbidden', autorRemovido: 'forbidden' },
  },
  acolhedor: {
    // 9.2, 9.3, 9.5: só os visitantes dos quais é Responsável; os outros "não existem".
    'visitor.read': { responsavelECriador: 'allow', responsavelNaoCriador: 'allow', naoResponsavel: 'not_found' },
    'visitor.move': { responsavelECriador: 'allow', responsavelNaoCriador: 'allow', naoResponsavel: 'not_found' },
    'visitor.annotate': {
      responsavelECriador: 'allow',
      responsavelNaoCriador: 'allow',
      naoResponsavel: 'not_found',
    },
    // 9.4: editar exige ser Responsável e também criador.
    'visitor.edit': {
      responsavelECriador: 'allow',
      responsavelNaoCriador: 'forbidden',
      naoResponsavel: 'not_found',
    },
    // 9.6, 9.7: proibido nos próprios; nos de outro Responsável vale o not_found de 9.5.
    'visitor.changeResponsible': {
      responsavelECriador: 'forbidden',
      responsavelNaoCriador: 'forbidden',
      naoResponsavel: 'not_found',
    },
    'visitor.delete': {
      responsavelECriador: 'forbidden',
      responsavelNaoCriador: 'forbidden',
      naoResponsavel: 'not_found',
    },
    'workflow.configure': { organizacao: 'forbidden' }, // 5.13
    'tag.manage': { organizacao: 'forbidden' }, // 8.7
    'user.manage': { organizacao: 'forbidden' }, // 4.7
    'import.run': { organizacao: 'forbidden' }, // 12.15
    'report.filterByResponsible': { organizacao: 'forbidden' }, // 13.5
    'note.edit': { autor: 'allow', naoAutor: 'forbidden', autorRemovido: 'forbidden' }, // 11.4
  },
};

type Cell = { role: Role; action: Action; relation: Relation; expected: Decision };

const ROLES: readonly Role[] = ['gestor', 'acolhedor'];

const CELLS: readonly Cell[] = ROLES.flatMap((role) =>
  (Object.keys(REFERENCE[role]) as Action[]).flatMap((action) =>
    (Object.entries(REFERENCE[role][action]) as [Relation, Decision][]).map(([relation, expected]) => ({
      role,
      action,
      relation,
      expected,
    })),
  ),
);

/** Ids de uma rodada e os valores que a relação deixa livres. */
type Scenario = {
  orgId: string;
  actorId: string;
  otherId: string;
  creatorNotActor: string | null; // responsavelNaoCriador: outro usuário ou removido
  responsibleNotActor: string | null; // naoResponsavel: outro usuário ou vazio
  anyCreator: string | null; // naoResponsavel: o próprio ator, outro usuário ou removido
  withOrgResource: boolean; // ação de gestão com ou sem recurso
};

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    orgId: fc.uuid(),
    users: fc.tuple(fc.uuid(), fc.uuid()).filter(([a, b]) => a !== b),
  })
  .chain(({ orgId, users: [actorId, otherId] }) =>
    fc.record({
      orgId: fc.constant(orgId),
      actorId: fc.constant(actorId),
      otherId: fc.constant(otherId),
      creatorNotActor: fc.constantFrom<string | null>(otherId, null),
      responsibleNotActor: fc.constantFrom<string | null>(otherId, null),
      anyCreator: fc.constantFrom<string | null>(actorId, otherId, null),
      withOrgResource: fc.boolean(),
    }),
  );

function resourceFor(relation: Relation, s: Scenario): Resource | undefined {
  switch (relation) {
    case 'responsavelECriador':
      return { orgId: s.orgId, responsibleId: s.actorId, createdBy: s.actorId };
    case 'responsavelNaoCriador':
      return { orgId: s.orgId, responsibleId: s.actorId, createdBy: s.creatorNotActor };
    case 'naoResponsavel':
      return { orgId: s.orgId, responsibleId: s.responsibleNotActor, createdBy: s.anyCreator };
    case 'organizacao':
      return s.withOrgResource ? { orgId: s.orgId } : undefined;
    case 'autor':
      return { orgId: s.orgId, authorId: s.actorId };
    case 'naoAutor':
      return { orgId: s.orgId, authorId: s.otherId };
    case 'autorRemovido':
      return { orgId: s.orgId, authorId: null };
  }
}

describe('authorize: matriz de permissões', () => {
  // Feature: visitantes-app, Property 3: Matriz de permissões por perfil
  // **Validates: Requirements 4.7, 5.13, 8.7, 9.1, 9.2, 9.3, 9.4, 9.6, 9.7, 11.4, 12.15**
  it('devolve, na mesma Organização, a decisão da tabela de referência para todo perfil, ação e relação', async () => {
    await fc.assert(
      fc.property(scenarioArb, (s) => {
        for (const { role, action, relation, expected } of CELLS) {
          const actor: Actor = { userId: s.actorId, orgId: s.orgId, role };
          const resource = resourceFor(relation, s);
          expect(authorize(actor, action, resource), `${role} · ${action} · ${relation}`).toBe(expected);
        }
      }),
      { numRuns: 100 },
    );
  });
});
