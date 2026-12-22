// Relatórios pelo handler da Lambda, contra o PGlite com as migrations reais (Req. 13.1–13.6, 2.4).
//
// Os exemplos montam uma organização pequena com números calculados à mão. O teste de equivalência
// grava cenários gerados por shared/reports/arbitraries.testutil.ts (com ruído: notas que não são
// contato, eventos que não são movimentação, visitante `visible = false` e outra organização) e
// confere que a rota devolve exatamente `computeReport` sobre os mesmos dados.
import { randomUUID } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { nameKey } from '@visitantes/shared/names';
import type { MovementStatus } from '@visitantes/shared/types';
import { reportScenarioArb, type ReportScenario } from '@visitantes/shared/reports/arbitraries.testutil';
import {
  computeReport,
  type Report,
  type ReportData,
  type ReportFilters,
} from '@visitantes/shared/reports/compute';
import { periodBounds } from '@visitantes/shared/reports/periods';
import type { Actor } from '@visitantes/shared/policy';
import type { SqlClient } from '../db/client.ts';
import { call, useApi, type QueryValue } from '../test/call.ts';
import {
  createNote,
  createOrg,
  createSession,
  createTag,
  createUser,
  createVisitor,
  createWorkflow,
  seedOrg,
  type StageRow,
  type TestSession,
  type UserRow,
  type VisitorRow,
} from '../test/factories.ts';

const t = useApi();

/** 2026-12-22 12:00 em São Paulo. */
const NOW = Date.parse('2026-12-22T15:00:00.000Z');
const at = (iso: string) => new Date(iso);

const report = (session: TestSession, query: Record<string, QueryValue> = {}, now: number = NOW) =>
  call<Report>('GET', '/api/reports', { session, query, deps: { now: () => now } });

/** Evento `moved` com os campos que os relatórios leem. */
async function createMovement(
  sql: SqlClient,
  input: {
    visitor: { id: string; organizationId: string };
    from: StageRow;
    to: StageRow;
    status: MovementStatus;
    fromEnteredAt: Date;
    actor: { id: string; name: string };
    createdAt: Date;
  },
): Promise<void> {
  await sql.query(
    `INSERT INTO visitor_events (organization_id, visitor_id, type, from_stage_id, to_stage_id, from_stage_name,
       to_stage_name, from_position, to_position, to_kind, movement_status, from_stage_entered_at, actor_id,
       actor_name, created_at)
     VALUES ($1, $2, 'moved', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      input.visitor.organizationId,
      input.visitor.id,
      input.from.id,
      input.to.id,
      input.from.name,
      input.to.name,
      input.from.position,
      input.to.position,
      input.to.kind,
      input.status,
      input.fromEnteredAt,
      input.actor.id,
      input.actor.name,
      input.createdAt,
    ],
  );
}

const contact = (visitor: VisitorRow, author: UserRow, createdAt: string) =>
  createNote(t().admin, { visitor, author, isContact: true, channel: 'whatsapp', createdAt: at(createdAt) });

/**
 * Organização com três usuários ativos (Ana e Bruno, Acolhedores; Gabriela, Gestora), uma
 * desativada e uma convidada sem nada, e quatro visitantes no workflow do modelo inicial:
 * - v1 (Ana, 1ª visita 05/12): avançou para "Contato feito" em 06/12 (Ana, 1 dia em
 *   "Primeira visita"); contato da Ana em 06/12. Atrasado (16 dias, prazo 7).
 * - v2 (Bruno, 10/12): concluiu em 15/12 (Gabriela, 5 dias na primeira etapa); contato do Bruno
 *   em 20/12.
 * - v3 (sem Responsável, 20/11, fora do Período): parado na primeira etapa desde 20/11. Atrasado.
 * - v4 (Ana, 01/12): parado na primeira etapa desde 01/12; contato do Bruno em 02/12. Atrasado.
 * E registros que não contam: contato da Ana fora do Período, nota que não é contato e evento
 * `edited`.
 */
async function seedReportOrg() {
  const sql = t().admin;
  const org = await createOrg(sql);
  const ana = await createUser(sql, { org, role: 'acolhedor', name: 'Ana' });
  const bruno = await createUser(sql, { org, role: 'acolhedor', name: 'Bruno' });
  const gabriela = await createUser(sql, { org, role: 'gestor', name: 'Gabriela' });
  const diego = await createUser(sql, { org, role: 'acolhedor', name: 'Diego', status: 'deactivated' });
  const elisa = await createUser(sql, { org, role: 'acolhedor', name: 'Elisa', status: 'invited' });
  const workflow = await createWorkflow(sql, { org, createdBy: gabriela });
  const [s0, s1, s2, s3, s4] = workflow.stages as [StageRow, StageRow, StageRow, StageRow, StageRow];
  const tag = await createTag(sql, { org });

  const v1 = await createVisitor(sql, {
    workflow,
    stage: s1,
    responsible: ana,
    firstVisitDate: '2026-12-05',
    stageEnteredAt: at('2026-12-06T12:00:00Z'),
    tags: [tag],
  });
  await createMovement(sql, {
    visitor: v1,
    from: s0,
    to: s1,
    status: 'avancou',
    fromEnteredAt: at('2026-12-05T12:00:00Z'),
    actor: ana,
    createdAt: at('2026-12-06T12:00:00Z'),
  });
  await contact(v1, ana, '2026-12-06T12:00:00Z');
  await contact(v1, ana, '2026-11-30T12:00:00Z'); // fora do Período
  await createNote(sql, { visitor: v1, author: ana, isContact: false, createdAt: at('2026-12-07T12:00:00Z') });
  await sql.query(
    `INSERT INTO visitor_events (organization_id, visitor_id, type, actor_id, actor_name, created_at)
     VALUES ($1, $2, 'edited', $3, $4, $5)`,
    [org.id, v1.id, ana.id, ana.name, at('2026-12-07T12:00:00Z')],
  );

  const v2 = await createVisitor(sql, {
    workflow,
    stage: s3,
    responsible: bruno,
    firstVisitDate: '2026-12-10',
    stageEnteredAt: at('2026-12-15T12:00:00Z'),
  });
  await createMovement(sql, {
    visitor: v2,
    from: s0,
    to: s3,
    status: 'concluiu',
    fromEnteredAt: at('2026-12-10T12:00:00Z'),
    actor: gabriela,
    createdAt: at('2026-12-15T12:00:00Z'),
  });
  await contact(v2, bruno, '2026-12-20T12:00:00Z');

  const v3 = await createVisitor(sql, {
    workflow,
    stage: s0,
    responsible: null,
    createdBy: gabriela,
    firstVisitDate: '2026-11-20',
    stageEnteredAt: at('2026-11-20T12:00:00Z'),
  });

  const v4 = await createVisitor(sql, {
    workflow,
    stage: s0,
    responsible: ana,
    firstVisitDate: '2026-12-01',
    stageEnteredAt: at('2026-12-01T12:00:00Z'),
  });
  await contact(v4, bruno, '2026-12-02T12:00:00Z');

  return {
    org,
    users: { ana, bruno, gabriela, diego, elisa },
    workflow,
    stages: { s0, s1, s2, s3, s4 },
    tag,
    visitors: { v1, v2, v3, v4 },
    sessions: {
      ana: await createSession(sql, ana, { lastSeenAt: new Date(NOW) }),
      bruno: await createSession(sql, bruno, { lastSeenAt: new Date(NOW) }),
      gabriela: await createSession(sql, gabriela, { lastSeenAt: new Date(NOW) }),
    },
  };
}

type Seeded = Awaited<ReturnType<typeof seedReportOrg>>;

const DECEMBER = { preset: 'month', from: '2026-12-01', to: '2026-12-31' } as const;
const DECEMBER_WEEKS = [
  { from: '2026-12-01', to: '2026-12-06' },
  { from: '2026-12-07', to: '2026-12-13' },
  { from: '2026-12-14', to: '2026-12-20' },
  { from: '2026-12-21', to: '2026-12-27' },
  { from: '2026-12-28', to: '2026-12-31' },
];

function stageCounts(s: Seeded, counts: [number, number, number, number, number]) {
  return Object.values(s.stages).map((stage, i) => ({
    stageId: stage.id,
    workflowId: s.workflow.id,
    name: stage.name,
    position: stage.position,
    count: counts[i] ?? 0,
  }));
}

const weeks = (counts: number[]) => DECEMBER_WEEKS.map((w, i) => ({ ...w, count: counts[i] ?? 0 }));
const rate = (count: number, size: number) => ({ count, percent: size === 0 ? null : (count * 100) / size });

describe('GET /api/reports', () => {
  it('Gestor: relatório da organização inteira, com tabela por Responsável de todos os usuários', async () => {
    const s = await seedReportOrg();
    const res = await report(s.sessions.gabriela, { preset: 'month', ref: '2026-12-10' });
    expect(res.status).toBe(200);
    const { ana, bruno, gabriela, diego, elisa } = s.users;
    const row = (u: UserRow | null, assigned: number, contacts: number, movements: number, overdue: number) => ({
      userId: u?.id ?? null,
      name: u?.name ?? null,
      assigned,
      contacts,
      movements,
      overdue,
    });
    expect(res.json).toEqual<Report>({
      period: DECEMBER,
      empty: false,
      participants: 3,
      newVisitors: 3,
      visitorsByStage: stageCounts(s, [2, 1, 0, 1, 0]),
      movementsByStatus: { avancou: 1, retrocedeu: 0, concluiu: 1, encerrou: 0 },
      movementsTotal: 2,
      newBySubperiod: weeks([2, 1]),
      returnRate: rate(2, 3),
      integrationRate: rate(1, 3),
      dropoutRate: rate(0, 3),
      // Atrasos até o primeiro contato: 1,375, 1,375 e 10,375 dias
      contacts: { total: 3, medianDaysToFirstContact: 1.4, firstContactWithin7Days: rate(2, 3) },
      averageDaysByStage: [{ stageId: s.stages.s0.id, name: s.stages.s0.name, movements: 2, averageDays: 3 }],
      overdue: 3,
      byResponsible: [
        row(ana, 2, 1, 1, 2),
        row(bruno, 1, 2, 0, 0),
        row(diego, 0, 0, 0, 0),
        row(elisa, 0, 0, 0, 0),
        row(gabriela, 0, 0, 1, 0),
        row(null, 1, 0, 0, 1),
      ],
    });
  });

  it('Acolhedor: só os visitantes dele e os contatos e movimentações que ele fez, sem tabela por Responsável', async () => {
    const s = await seedReportOrg();
    const ana = await report(s.sessions.ana, { preset: 'month', ref: '2026-12-10' });
    expect(ana.status).toBe(200);
    expect(ana.json).toEqual<Report>({
      period: DECEMBER,
      empty: false,
      participants: 2,
      newVisitors: 2,
      visitorsByStage: stageCounts(s, [1, 1, 0, 0, 0]),
      movementsByStatus: { avancou: 1, retrocedeu: 0, concluiu: 0, encerrou: 0 },
      movementsTotal: 1,
      newBySubperiod: weeks([2]),
      returnRate: rate(1, 2),
      integrationRate: rate(0, 2),
      dropoutRate: rate(0, 2),
      contacts: { total: 1, medianDaysToFirstContact: 1.4, firstContactWithin7Days: rate(1, 2) },
      averageDaysByStage: [{ stageId: s.stages.s0.id, name: s.stages.s0.name, movements: 1, averageDays: 1 }],
      overdue: 2,
      byResponsible: null,
    });

    // O contato do Bruno em v4 (da Ana) conta para ele, não para ela
    const bruno = await report(s.sessions.bruno, { preset: 'month', ref: '2026-12-10' });
    expect(bruno.status).toBe(200);
    expect(bruno.json).toMatchObject({
      participants: 1,
      newVisitors: 1,
      movementsTotal: 0,
      returnRate: rate(1, 1),
      integrationRate: rate(1, 1),
      contacts: { total: 2, medianDaysToFirstContact: 10.4, firstContactWithin7Days: rate(0, 1) },
      byResponsible: null,
    });

    // O Gestor filtrando pelo Bruno vê os mesmos números, mais a tabela
    const filtered = await report(s.sessions.gabriela, {
      preset: 'month',
      ref: '2026-12-10',
      responsible_id: s.users.bruno.id,
    });
    expect(filtered.status).toBe(200);
    expect({ ...filtered.json, byResponsible: null }).toEqual(bruno.json);
    expect(filtered.json.byResponsible?.map((r) => [r.name, r.assigned, r.contacts, r.movements])).toEqual([
      ['Ana', 0, 0, 0],
      ['Bruno', 1, 2, 0],
      ['Diego', 0, 0, 0],
      ['Elisa', 0, 0, 0],
      ['Gabriela', 0, 0, 0],
      [null, 0, 0, 0],
    ]);
  });

  it('Acolhedor com responsible_id: 403, mesmo com o próprio id ou um valor malformado', async () => {
    const s = await seedReportOrg();
    for (const value of [s.users.bruno.id, s.users.ana.id, 'qualquer']) {
      const res = await report(s.sessions.ana, { responsible_id: value });
      expect(res.status).toBe(403);
      expect(res.json).toEqual({ error: 'Você não tem permissão para executar esta ação.' });
    }
    // Vazio conta como ausente
    expect((await report(s.sessions.ana, { responsible_id: '' })).status).toBe(200);
  });

  it('filtros inválidos: 422 com mensagem em português e o campo', async () => {
    const s = await seedReportOrg();
    const cases: [Record<string, QueryValue>, { error: string; field: string }][] = [
      [{ preset: 'trimestre' }, { error: 'Tipo de período inválido', field: 'preset' }],
      [{ preset: 'custom', from: '2026-12-31', to: '2026-12-01' }, { error: 'A data inicial do período deve ser anterior ou igual à data final', field: 'from' }],
      [{ preset: 'custom', to: '2026-12-01' }, { error: 'Informe a data inicial do período', field: 'from' }],
      [{ preset: 'custom', from: '2026-02-30', to: '2026-03-01' }, { error: 'Data inicial do período inválida', field: 'from' }],
      [{ preset: 'week', ref: 'ontem' }, { error: 'Data de referência do período inválida', field: 'ref' }],
      [{ preset: 'month', from: '2026-12-01', to: '2026-12-31' }, { error: 'As datas inicial e final só valem no período personalizado', field: 'from' }],
      [{ workflow_id: 'abc' }, { error: 'Workflow inválido', field: 'workflow_id' }],
      [{ tag_ids: [s.tag.id, 'abc'] }, { error: 'Tag inválida', field: 'tag_ids.1' }],
    ];
    for (const [query, body] of cases) {
      const res = await report(s.sessions.gabriela, query);
      expect({ query, status: res.status, body: res.json }).toEqual({ query, status: 422, body });
    }
  });

  it('workflow, tag ou Responsável de outra organização: a mesma 422 de um id inexistente', async () => {
    const s = await seedReportOrg();
    const other = await seedOrg(t().admin);
    const cases: [string, Record<string, QueryValue>, Record<string, QueryValue>, { error: string; field: string }][] = [
      ['workflow', { workflow_id: other.workflow.id }, { workflow_id: randomUUID() }, { error: 'Workflow inválido', field: 'workflow_id' }],
      ['tag', { tag_ids: [s.tag.id, other.tag.id] }, { tag_ids: [randomUUID()] }, { error: 'Uma das tags escolhidas não existe mais.', field: 'tag_ids' }],
      ['responsável', { responsible_id: other.acolhedor.id }, { responsible_id: randomUUID() }, { error: 'Responsável inválido', field: 'responsible_id' }],
    ];
    for (const [what, fromOtherOrg, missing, body] of cases) {
      for (const query of [fromOtherOrg, missing]) {
        const res = await report(s.sessions.gabriela, query);
        expect({ what, status: res.status, body: res.json }).toEqual({ what, status: 422, body });
      }
    }
    // Workflow arquivado e usuários desativados ou convidados da própria organização valem
    const archived = await createWorkflow(t().admin, { org: s.org, archived: true });
    for (const query of [{ workflow_id: archived.id }, { responsible_id: s.users.diego.id }, { responsible_id: s.users.elisa.id }]) {
      expect((await report(s.sessions.gabriela, query)).status).toBe(200);
    }
  });

  it('visitantes com visible = false e dados de outra organização não mudam nenhum número', async () => {
    const s = await seedReportOrg();
    const query = { preset: 'year', ref: '2026-06-01' };
    const before = {
      gestor: (await report(s.sessions.gabriela, query)).json,
      ana: (await report(s.sessions.ana, query)).json,
    };

    // Importação não publicada: visitante da Ana com contato e movimentação dela no Período
    const hidden = await createVisitor(t().admin, {
      workflow: s.workflow,
      responsible: s.users.ana,
      firstVisitDate: '2026-12-03',
      stageEnteredAt: at('2026-12-03T12:00:00Z'),
      tags: [s.tag],
      visible: false,
    });
    await contact(hidden, s.users.ana, '2026-12-04T12:00:00Z');
    await createMovement(t().admin, {
      visitor: hidden,
      from: s.stages.s0,
      to: s.stages.s4,
      status: 'encerrou',
      fromEnteredAt: at('2026-12-03T12:00:00Z'),
      actor: s.users.ana,
      createdAt: at('2026-12-05T12:00:00Z'),
    });
    // Outra organização com visitantes, contatos e movimentações no Período, inclusive com a Ana
    // como Responsável e autora (ids que não deveriam existir lá)
    const other = await seedOrg(t().admin);
    const foreign = await createVisitor(t().admin, {
      workflow: other.workflow,
      responsible: s.users.ana,
      firstVisitDate: '2026-12-02',
      stageEnteredAt: at('2026-12-02T12:00:00Z'),
    });
    for (const v of [foreign, other.visitor]) {
      await createNote(t().admin, { visitor: v, author: s.users.ana, isContact: true, createdAt: at('2026-12-03T12:00:00Z') });
      await createMovement(t().admin, {
        visitor: v,
        from: other.workflow.stages[0] as StageRow,
        to: other.workflow.stages[1] as StageRow,
        status: 'avancou',
        fromEnteredAt: at('2026-12-02T12:00:00Z'),
        actor: s.users.ana,
        createdAt: at('2026-12-04T12:00:00Z'),
      });
    }

    expect((await report(s.sessions.gabriela, query)).json).toEqual(before.gestor);
    expect((await report(s.sessions.ana, query)).json).toEqual(before.ana);
    expect(before.ana.participants).toBe(2);
  });

  it('filtros de workflow e tags (chave repetida ou com vírgula); sem workflow, etapas de todos', async () => {
    const s = await seedReportOrg();
    const tag2 = await createTag(t().admin, { org: s.org });
    const w2 = await createWorkflow(t().admin, { org: s.org, stages: [{ name: 'Chegada' }] });
    await createVisitor(t().admin, {
      workflow: w2,
      responsible: s.users.ana,
      firstVisitDate: '2026-12-08',
      stageEnteredAt: at('2026-12-08T12:00:00Z'),
      tags: [tag2],
    });
    const month = { preset: 'month', ref: '2026-12-10' };
    const all = await report(s.sessions.gabriela, month);
    expect(all.json).toMatchObject({ participants: 4, newVisitors: 4 });
    expect(all.json.visitorsByStage).toHaveLength(6);

    const w1 = await report(s.sessions.gabriela, { ...month, workflow_id: s.workflow.id });
    expect(w1.json).toMatchObject({ participants: 3, newVisitors: 3, movementsTotal: 2 });
    expect(w1.json.visitorsByStage.map((r) => r.stageId)).toEqual(Object.values(s.stages).map((st) => st.id));

    const only2 = await report(s.sessions.gabriela, { ...month, workflow_id: w2.id });
    expect(only2.json).toMatchObject({ participants: 1, newVisitors: 1, movementsTotal: 0, contacts: { total: 0 } });

    // Tag do v1 só: v1 e os registros dele
    const tagged = await report(s.sessions.gabriela, { ...month, tag_ids: [s.tag.id] });
    expect(tagged.json).toMatchObject({ participants: 1, newVisitors: 1, movementsTotal: 1, contacts: { total: 1 } });
    // As duas tags, repetindo a chave ou com vírgula
    const both = await report(s.sessions.gabriela, { ...month, tag_ids: [s.tag.id, tag2.id] });
    const comma = await report(s.sessions.gabriela, { ...month, tag_ids: `${s.tag.id},${tag2.id}` });
    expect(both.json).toMatchObject({ participants: 2, newVisitors: 2 });
    expect(comma.json).toEqual(both.json);
  });

  it('sem preset nem ref: o mês de hoje em São Paulo; Período sem dados devolve empty', async () => {
    const s = await seedReportOrg();
    // 2026-12-31 23:00 em São Paulo, já 2027-01-01 em UTC
    const newYearsEve = Date.parse('2027-01-01T02:00:00Z');
    const late = await createSession(t().admin, s.users.ana, { lastSeenAt: new Date(newYearsEve) });
    const res = await report(late, {}, newYearsEve);
    expect(res.status).toBe(200);
    expect(res.json.period).toEqual(DECEMBER);

    const empty = await report(s.sessions.ana, { preset: 'custom', from: '2020-01-01', to: '2020-01-31' });
    expect(empty.status).toBe(200);
    // A Ana ainda tem visitantes (V não depende do Período): não é vazio
    expect(empty.json).toMatchObject({ empty: false, participants: 0, newVisitors: 0 });
    const outsider = await createUser(t().admin, { org: s.org, role: 'acolhedor' });
    const session = await createSession(t().admin, outsider, { lastSeenAt: new Date(NOW) });
    const none = await report(session, { preset: 'week', ref: '2026-12-22' });
    expect(none.json).toMatchObject({ empty: true, participants: 0, overdue: 0, byResponsible: null });
  });
});

// ---------------------------------------------------------------------------------------------
// Equivalência com `computeReport` em cenários gerados

/** Os ids dos geradores ('v12', 'wf-a/B'...) viram uuids, sempre o mesmo para o mesmo texto. */
function uuidMap(): (id: string) => string {
  const map = new Map<string, string>();
  return (id) => {
    let uuid = map.get(id);
    if (uuid === undefined) {
      uuid = randomUUID();
      map.set(id, uuid);
    }
    return uuid;
  };
}

type MappedScenario = {
  orgId: string;
  data: ReportData;
  /** Usuários com perfil, para gravar. */
  users: { id: string; name: string; role: 'gestor' | 'acolhedor' }[];
  tagIds: string[];
  workflowIds: string[];
  filters: ReportFilters;
  actor: Actor;
  now: Date;
};

/**
 * Cenário com uuids. Os filtros que apontam para algo inexistente (workflow e tag inexistentes,
 * usuário removido) saem, porque a rota responde 422 a eles (testado acima); o Responsável do
 * Acolhedor também sai (403), e `computeReport` o ignora de qualquer jeito.
 */
function mapScenario(s: ReportScenario): MappedScenario {
  const u = uuidMap();
  const opt = (id: string | null) => (id === null ? null : u(id));
  const known = {
    workflows: new Set(s.org.workflowIds),
    tags: new Set(s.org.tagIds),
    users: new Set(s.org.users.map((x) => x.id)),
  };
  const { workflowId, tagIds, responsibleId } = s.filters;
  return {
    orgId: u(s.org.orgId),
    data: {
      visitors: s.data.visitors.map((v) => ({
        ...v,
        id: u(v.id),
        workflowId: u(v.workflowId),
        stageId: u(v.stageId),
        responsibleId: opt(v.responsibleId),
        tagIds: v.tagIds.map(u),
      })),
      stages: s.data.stages.map((st) => ({ ...st, id: u(st.id), workflowId: u(st.workflowId) })),
      movements: s.data.movements.map((m) => ({
        ...m,
        id: u(m.id),
        visitorId: u(m.visitorId),
        fromStageId: opt(m.fromStageId),
        actorId: opt(m.actorId),
      })),
      contacts: s.data.contacts.map((c) => ({ ...c, id: u(c.id), visitorId: u(c.visitorId), authorId: opt(c.authorId) })),
      users: s.data.users.map((x) => ({ ...x, id: u(x.id) })),
    },
    users: s.org.users.map((x): MappedScenario['users'][number] => ({
      id: u(x.id),
      name: x.name,
      role: s.org.gestorIds.includes(x.id) ? 'gestor' : 'acolhedor',
    })),
    tagIds: s.org.tagIds.map(u),
    workflowIds: s.org.workflowIds.map(u),
    filters: {
      period: s.filters.period,
      workflowId: workflowId != null && known.workflows.has(workflowId) ? u(workflowId) : null,
      tagIds: (tagIds ?? []).filter((id) => known.tags.has(id)).map(u),
      responsibleId:
        s.actor.role === 'gestor' && responsibleId != null && known.users.has(responsibleId) ? u(responsibleId) : null,
    },
    actor: { ...s.actor, userId: u(s.actor.userId), orgId: u(s.org.orgId) },
    now: s.now,
  };
}

const USER_STATUSES = ['active', 'deactivated', 'invited'] as const;

/** Grava o cenário e o ruído (que não pode mudar o relatório). Devolve a sessão do ator. */
async function insertScenario(sql: SqlClient, m: MappedScenario): Promise<TestSession> {
  const org = m.orgId;
  await sql.query('INSERT INTO organizations (id, name) VALUES ($1, $2)', [org, 'Igreja gerada']);
  for (const [i, user] of m.users.entries()) {
    const status = user.id === m.actor.userId ? 'active' : USER_STATUSES[i % USER_STATUSES.length];
    await sql.query(
      `INSERT INTO users (id, organization_id, name, email, email_key, role, status)
       VALUES ($1, $2, $3, $4, $4, $5, $6)`,
      [user.id, org, user.name, `${user.id}@teste.local`, user.role, status],
    );
  }
  for (const [i, id] of m.workflowIds.entries()) {
    await sql.query('INSERT INTO workflows (id, organization_id, name, name_key) VALUES ($1, $2, $3, $3)', [
      id,
      org,
      `workflow ${i}`,
    ]);
  }
  for (const [i, id] of m.tagIds.entries()) {
    await sql.query(`INSERT INTO tags (id, organization_id, name, name_key, color) VALUES ($1, $2, $3, $3, 'blue')`, [
      id,
      org,
      `tag ${i}`,
    ]);
  }
  const { stages, visitors, movements, contacts } = m.data;
  for (const st of stages) {
    await sql.query(
      `INSERT INTO stages (id, organization_id, workflow_id, name, name_key, position, kind, expected_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [st.id, org, st.workflowId, st.name, nameKey(st.name), st.position, st.kind, st.expectedDays],
    );
  }
  await insertVisitors(sql, org, visitors, true);
  await insertContacts(sql, org, contacts);
  await insertMovements(sql, org, movements);

  // Ruído: nota que não é contato e evento `edited` em cada visitante, no instante de entrada na etapa
  const someone = m.users[0]?.id ?? null;
  await sql.query(
    `INSERT INTO notes (organization_id, visitor_id, author_id, author_name, body, is_contact, created_at)
     SELECT $1::uuid, vid, $2::uuid, 'Autor', 'Nota', false, at FROM unnest($3::uuid[], $4::timestamptz[]) AS t(vid, at)`,
    [org, m.actor.userId, visitors.map((v) => v.id), visitors.map((v) => v.stageEnteredAt)],
  );
  await sql.query(
    `INSERT INTO visitor_events (organization_id, visitor_id, type, actor_id, created_at)
     SELECT $1::uuid, vid, 'edited', $2::uuid, at FROM unnest($3::uuid[], $4::timestamptz[]) AS t(vid, at)`,
    [org, m.actor.userId, visitors.map((v) => v.id), visitors.map((v) => v.stageEnteredAt)],
  );
  // Ruído: visitante não publicado do ator, com todas as tags e registros dele no começo do Período
  const firstStage = stages.find((st) => st.position === 0);
  const start = new Date(periodBounds(m.filters.period).start);
  if (firstStage !== undefined) {
    const hidden = {
      id: randomUUID(),
      workflowId: firstStage.workflowId,
      stageId: firstStage.id,
      responsibleId: m.actor.userId,
      tagIds: m.tagIds,
      firstVisitDate: m.filters.period.from,
      stageEnteredAt: start,
    };
    await insertVisitors(sql, org, [hidden], false);
    await insertContacts(sql, org, [{ id: randomUUID(), visitorId: hidden.id, authorId: m.actor.userId, createdAt: start }]);
    await insertMovements(sql, org, [
      {
        id: randomUUID(),
        visitorId: hidden.id,
        fromStageId: firstStage.id,
        toPosition: 1,
        toKind: 'done',
        movementStatus: 'concluiu',
        fromStageEnteredAt: start,
        actorId: m.actor.userId,
        createdAt: start,
      },
    ]);
  }
  // Ruído: outra organização com um visitante do ator (id que não deveria existir lá), com
  // registros dele no Período
  const other = await createOrg(sql);
  const otherWorkflow = await createWorkflow(sql, { org: other, stages: [{ name: 'A' }, { name: 'B', kind: 'done' }] });
  const foreign = await createVisitor(sql, {
    workflow: otherWorkflow,
    responsible: { id: m.actor.userId },
    firstVisitDate: m.filters.period.from,
    stageEnteredAt: start,
  });
  await insertContacts(sql, other.id, [{ id: randomUUID(), visitorId: foreign.id, authorId: m.actor.userId, createdAt: start }]);
  await insertMovements(sql, other.id, [
    {
      id: randomUUID(),
      visitorId: foreign.id,
      fromStageId: otherWorkflow.stages[0]?.id ?? null,
      toPosition: 1,
      toKind: 'done',
      movementStatus: 'concluiu',
      fromStageEnteredAt: start,
      actorId: someone,
      createdAt: start,
    },
  ]);

  return createSession(sql, { id: m.actor.userId }, { lastSeenAt: m.now });
}

async function insertVisitors(sql: SqlClient, org: string, visitors: ReportData['visitors'], visible: boolean) {
  if (visitors.length === 0) return;
  await sql.query(
    `INSERT INTO visitors (id, organization_id, workflow_id, stage_id, responsible_id, full_name, first_visit_date,
       stage_entered_at, visible)
     SELECT id, $1::uuid, wf, st, resp, 'Visitante', fvd, sea, $2::boolean FROM unnest($3::uuid[], $4::uuid[], $5::uuid[],
       $6::uuid[], $7::date[], $8::timestamptz[]) AS t(id, wf, st, resp, fvd, sea)`,
    [
      org,
      visible,
      visitors.map((v) => v.id),
      visitors.map((v) => v.workflowId),
      visitors.map((v) => v.stageId),
      visitors.map((v) => v.responsibleId),
      visitors.map((v) => v.firstVisitDate),
      visitors.map((v) => v.stageEnteredAt),
    ],
  );
  const links = visitors.flatMap((v) => v.tagIds.map((tagId) => [v.id, tagId] as const));
  if (links.length > 0) {
    await sql.query(
      `INSERT INTO visitor_tags (visitor_id, tag_id, organization_id)
       SELECT vid, tid, $1::uuid FROM unnest($2::uuid[], $3::uuid[]) AS t(vid, tid)`,
      [org, links.map((l) => l[0]), links.map((l) => l[1])],
    );
  }
}

async function insertContacts(sql: SqlClient, org: string, contacts: ReportData['contacts']) {
  if (contacts.length === 0) return;
  await sql.query(
    `INSERT INTO notes (id, organization_id, visitor_id, author_id, author_name, body, is_contact, channel, created_at)
     SELECT id, $1::uuid, vid, aid, 'Autor', 'Contato', true, 'whatsapp', at
       FROM unnest($2::uuid[], $3::uuid[], $4::uuid[], $5::timestamptz[]) AS t(id, vid, aid, at)`,
    [org, contacts.map((c) => c.id), contacts.map((c) => c.visitorId), contacts.map((c) => c.authorId), contacts.map((c) => c.createdAt)],
  );
}

async function insertMovements(sql: SqlClient, org: string, movements: ReportData['movements']) {
  if (movements.length === 0) return;
  await sql.query(
    `INSERT INTO visitor_events (id, organization_id, visitor_id, type, from_stage_id, to_position, to_kind,
       movement_status, from_stage_entered_at, actor_id, created_at)
     SELECT id, $1::uuid, vid, 'moved', fsid, tpos, tkind, st, fsea, aid, at
       FROM unnest($2::uuid[], $3::uuid[], $4::uuid[], $5::int[], $6::text[], $7::text[], $8::timestamptz[],
         $9::uuid[], $10::timestamptz[]) AS t(id, vid, fsid, tpos, tkind, st, fsea, aid, at)`,
    [
      org,
      movements.map((x) => x.id),
      movements.map((x) => x.visitorId),
      movements.map((x) => x.fromStageId),
      movements.map((x) => x.toPosition),
      movements.map((x) => x.toKind),
      movements.map((x) => x.movementStatus),
      movements.map((x) => x.fromStageEnteredAt),
      movements.map((x) => x.actorId),
      movements.map((x) => x.createdAt),
    ],
  );
}

/** Filtros como a query string do portal. */
function queryOf(filters: ReportFilters): Record<string, QueryValue> {
  const { period } = filters;
  return {
    ...(period.preset === 'custom'
      ? { preset: 'custom', from: period.from, to: period.to }
      : { preset: period.preset, ref: period.from }),
    workflow_id: filters.workflowId ?? undefined,
    tag_ids: filters.tagIds ?? undefined,
    responsible_id: filters.responsibleId ?? undefined,
  };
}

describe('GET /api/reports: equivalência com computeReport', () => {
  it('em cenários gerados gravados no banco, a rota devolve exatamente computeReport dos mesmos dados', async () => {
    let runs = 0;
    await fc.assert(
      fc.asyncProperty(reportScenarioArb(), async (scenario) => {
        await t().reset();
        const m = mapScenario(scenario);
        const session = await insertScenario(t().admin, m);
        const res = await call<Report>('GET', '/api/reports', {
          session,
          query: queryOf(m.filters),
          deps: { now: () => m.now.getTime() },
        });
        expect(res.status).toBe(200);
        const expected = computeReport(m.data, m.filters, m.actor, m.now);
        expect(res.json).toEqual(JSON.parse(JSON.stringify(expected)));
        runs++;
      }),
      { numRuns: 40 },
    );
    expect(runs).toBeGreaterThanOrEqual(40);
  }, 180_000);
});
