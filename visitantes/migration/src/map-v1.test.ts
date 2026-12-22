// mapV1 (map-v1.ts): a fixture de exemplo e exports montados à mão (sempre validados por
// parseV1Export, como no run.ts), e as linhas geradas gravadas no schema real de destino: as
// migrations de api/src/db/migrations aplicadas no PGlite pelo mesmo runner da API, no dialeto
// `postgres` (CREATE INDEX ASYNC vira CREATE INDEX e o arquivo dsql-only é pulado).
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadMigrations, migrate } from '../../api/src/db/migrate.ts';
import {
  destinationId,
  MAPPED_TABLES,
  mapV1,
  MapV1Error,
  PLACEHOLDERS,
  uuidV5,
  type MappedData,
  type MappedTable,
  type MappingWarning,
  type VisitorEventRow,
} from './map-v1.ts';
import {
  parseV1Export,
  type V1Event,
  type V1Export,
  type V1Organization,
  type V1Role,
  type V1Stage,
  type V1User,
  type V1Visitor,
  type V1Workflow,
} from './v1-export.ts';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const SAMPLE = parseV1Export(
  JSON.parse(await readFile(new URL('./fixtures/export-v1.sample.json', import.meta.url), 'utf8')),
);

// Ids da fixture
const ORG = '6f0c8e2a-1b2c-4d3e-8f40-000000000001';
const CARLA = 'a1a1a1a1-0000-4000-8000-000000000001'; // coordenadora
const LUCAS = 'a1a1a1a1-0000-4000-8000-000000000002'; // líder
const SARA = 'a1a1a1a1-0000-4000-8000-000000000003'; // secretária
const WF = 'b2b2b2b2-0000-4000-8000-000000000001';
const WF_ARCHIVED = 'b2b2b2b2-0000-4000-8000-000000000002';
const STAGE = (n: number) => `c3c3c3c3-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VISITOR = (n: number) => `d4d4d4d4-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = (n: number) => `f6f6f6f6-0000-4000-8000-${String(n).padStart(12, '0')}`;

function byLegacy<T extends { legacy_id: string }>(rows: readonly T[], legacyId: string): T {
  const row = rows.find((r) => r.legacy_id === legacyId);
  if (row === undefined) throw new Error(`linha com legacy_id ${legacyId} não encontrada`);
  return row;
}

function warningsOf(data: MappedData, legacyId: string): Pick<MappingWarning, 'entity' | 'code'>[] {
  return data.warnings.filter((w) => w.legacyId === legacyId).map(({ entity, code }) => ({ entity, code }));
}

// ---------------------------------------------------------------------------
// Exports montados à mão
// ---------------------------------------------------------------------------

const T = (day: number, micro = 0) => `2026-01-${String(day).padStart(2, '0')}T12:00:00.${String(micro).padStart(6, '0')}Z`;
const uid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

const org = (id: string, extra: Partial<V1Organization> = {}): V1Organization => ({ id, name: `Igreja ${id.slice(-2)}`, createdAt: T(1), ...extra });
const user = (id: string, organizationId: string, role: V1Role, email: string, extra: Partial<V1User> = {}): V1User => ({
  id,
  organizationId,
  name: `Pessoa ${id.slice(-2)}`,
  email,
  role,
  ...extra,
});
const workflow = (id: string, organizationId: string, extra: Partial<V1Workflow> = {}): V1Workflow => ({
  id,
  organizationId,
  name: 'Visitantes',
  archivedAt: null,
  createdBy: null,
  createdAt: T(1),
  ...extra,
});
const stage = (id: string, workflowId: string, position: number, extra: Partial<V1Stage> = {}): V1Stage => ({
  id,
  workflowId,
  name: `Etapa ${position}`,
  position,
  color: 'blue',
  expectedDays: null,
  kind: 'open',
  createdAt: T(1),
  ...extra,
});
const visitor = (id: string, organizationId: string, workflowId: string, stageId: string, extra: Partial<V1Visitor> = {}): V1Visitor => ({
  id,
  organizationId,
  workflowId,
  stageId,
  groupId: null,
  fullName: 'Visitante',
  phone: null,
  firstVisitDate: '2026-01-02',
  invitedBy: null,
  notes: null,
  stageEnteredAt: T(2),
  createdBy: null,
  createdAt: T(2),
  updatedAt: T(2),
  ...extra,
});
const event = (id: string, visitorId: string, type: V1Event['type'], createdAt: string, extra: Partial<V1Event> = {}): V1Event => ({
  id,
  visitorId,
  type,
  fromStageId: null,
  toStageId: null,
  fromStageName: null,
  toStageName: null,
  note: null,
  createdBy: null,
  createdAt,
  ...extra,
});

type Lists = Pick<V1Export, 'organizations' | 'users' | 'workflows' | 'stages' | 'visitors' | 'events'>;

/** Export completo (contagens e origem) a partir das listas, validado como o run.ts faz. */
function buildExport(lists: Lists): V1Export {
  const roles = (role: V1Role) => lists.users.filter((u) => u.role === role).length;
  const types = (type: V1Event['type']) => lists.events.filter((e) => e.type === type).length;
  return parseV1Export({
    schemaVersion: 1,
    exportedAt: '2026-12-22T13:00:00.000000Z',
    source: SAMPLE.source,
    counts: {
      organizations: lists.organizations.length,
      users: lists.users.length,
      workflows: lists.workflows.length,
      stages: lists.stages.length,
      visitors: lists.visitors.length,
      events: lists.events.length,
      usersByRole: { coordinator: roles('coordinator'), leader: roles('leader'), secretary: roles('secretary') },
      eventsByType: { created: types('created'), moved: types('moved'), note: types('note'), edited: types('edited') },
    },
    ...lists,
  });
}

// E-mails repetidos, usuário de outra organização e líder sem dados.
const DUP = {
  orgA: uid('a0000000', 1),
  orgB: uid('a0000000', 2),
  orgGone: uid('a0000000', 9), // organização atual de um líder, fora do export
  coordA: uid('a1000000', 1), // Ana@Igreja.org, Gestor em A
  leaderA: uid('a1000000', 2), // joao@igreja.org
  secretaryA: uid('a1000000', 3), // JOAO@IGREJA.ORG: mesma conta do leaderA
  leaderB: uid('a1000000', 4), // "ana@igreja.org ": mesma chave do coordA, em outra organização
  movedAway: uid('a1000000', 5), // líder que trocou de organização e moveu um card em A
  idle: uid('a1000000', 6), // secretário sem dados
  wfA: uid('a2000000', 1),
  wfB: uid('a2000000', 2),
  sA0: uid('a3000000', 1),
  sA1: uid('a3000000', 2),
  sB0: uid('a3000000', 3),
  vA: uid('a4000000', 1),
  vB: uid('a4000000', 2),
  eACreated: uid('a5000000', 1),
  eAMoved: uid('a5000000', 2),
  eBCreated: uid('a5000000', 3),
  eBNote: uid('a5000000', 4),
};
function duplicateEmailExport(): V1Export {
  return buildExport({
    organizations: [org(DUP.orgA), org(DUP.orgB)],
    users: [
      user(DUP.coordA, DUP.orgA, 'coordinator', 'Ana@Igreja.org'),
      user(DUP.leaderA, DUP.orgA, 'leader', 'joao@igreja.org'),
      user(DUP.secretaryA, DUP.orgA, 'secretary', 'JOAO@IGREJA.ORG'),
      user(DUP.leaderB, DUP.orgB, 'leader', 'ana@igreja.org '),
      user(DUP.movedAway, DUP.orgGone, 'leader', 'mudou@igreja.org'),
      user(DUP.idle, DUP.orgA, 'secretary', 'parado@igreja.org'),
    ],
    workflows: [workflow(DUP.wfA, DUP.orgA, { createdBy: DUP.leaderA }), workflow(DUP.wfB, DUP.orgB, { createdBy: DUP.leaderB })],
    stages: [stage(DUP.sA0, DUP.wfA, 0), stage(DUP.sA1, DUP.wfA, 1, { kind: 'done' }), stage(DUP.sB0, DUP.wfB, 0)],
    visitors: [
      visitor(DUP.vA, DUP.orgA, DUP.wfA, DUP.sA1, { createdBy: DUP.secretaryA }),
      visitor(DUP.vB, DUP.orgB, DUP.wfB, DUP.sB0, { createdBy: DUP.leaderB }),
    ],
    events: [
      event(DUP.eACreated, DUP.vA, 'created', T(2), { toStageId: DUP.sA0, toStageName: 'Etapa 0', createdBy: DUP.secretaryA }),
      event(DUP.eBCreated, DUP.vB, 'created', T(2), { toStageId: DUP.sB0, toStageName: 'Etapa 0', createdBy: DUP.leaderB }),
      event(DUP.eAMoved, DUP.vA, 'moved', T(3), {
        fromStageId: DUP.sA0,
        toStageId: DUP.sA1,
        fromStageName: 'Etapa 0',
        toStageName: 'Etapa 1',
        createdBy: DUP.movedAway,
      }),
      event(DUP.eBNote, DUP.vB, 'note', T(4), { note: 'Liguei.', createdBy: DUP.leaderB }),
    ],
  });
}

// Etapas fora de ordem, cores e prazos fora da faixa, nomes repetidos e movimentações incompletas.
const STG = {
  org: uid('b0000000', 1),
  coord: uid('b1000000', 1),
  wf1: uid('b2000000', 1),
  wf2: uid('b2000000', 2), // ativo com o mesmo nome do wf1
  wf3: uid('b2000000', 3), // arquivado com o mesmo nome
  inicio: uid('b3000000', 1), // posição 0
  inicioDup: uid('b3000000', 2), // posição 2, "INÍCIO"
  fim: uid('b3000000', 3), // posição 5, concluído
  other: uid('b3000000', 4), // etapa do wf2
  deleted: uid('b3000000', 99),
  v1: uid('b4000000', 1),
  v2: uid('b4000000', 2), // criado depois da própria movimentação
  m1: uid('b5000000', 1),
  m2: uid('b5000000', 2),
  m3: uid('b5000000', 3),
  m4: uid('b5000000', 4),
};
function stagesExport(): V1Export {
  return buildExport({
    organizations: [org(STG.org)],
    users: [user(STG.coord, STG.org, 'coordinator', 'coord@paz.org')],
    workflows: [
      workflow(STG.wf1, STG.org, { createdBy: STG.coord }),
      workflow(STG.wf2, STG.org, { name: ' visitantes ', createdAt: T(2) }),
      workflow(STG.wf3, STG.org, { archivedAt: T(5, 500000), createdAt: T(3) }),
    ],
    stages: [
      stage(STG.inicio, STG.wf1, 0, { name: 'Início', color: 'teal', expectedDays: 400 }),
      stage(STG.inicioDup, STG.wf1, 2, { name: 'INÍCIO', color: 'Green', expectedDays: 0 }),
      stage(STG.fim, STG.wf1, 5, { name: 'Fim', kind: 'done', expectedDays: 365 }),
      stage(STG.other, STG.wf2, 0, { name: 'Outra' }),
    ],
    visitors: [
      visitor(STG.v1, STG.org, STG.wf1, STG.fim, { createdBy: STG.coord, createdAt: T(2, 1) }),
      visitor(STG.v2, STG.org, STG.wf1, STG.inicio, { createdAt: T(9) }),
    ],
    events: [
      // Sem evento `created`: a entrada na primeira etapa é a criação do card.
      event(STG.m1, STG.v1, 'moved', T(3), { fromStageId: STG.fim, toStageId: STG.inicioDup, fromStageName: 'Fim', toStageName: 'INÍCIO' }),
      event(STG.m2, STG.v1, 'moved', T(4), { fromStageId: STG.inicioDup, toStageId: STG.other, fromStageName: 'INÍCIO', toStageName: 'Outra' }),
      event(STG.m3, STG.v1, 'moved', T(5), { fromStageId: STG.deleted, toStageId: STG.fim, fromStageName: 'Antiga', toStageName: null }),
      event(STG.m4, STG.v2, 'moved', T(8), { fromStageId: STG.fim, toStageId: STG.inicio, fromStageName: 'Fim', toStageName: 'Início' }),
    ],
  });
}

// Textos com U+0000, vazios ou longos, telefones fora do padrão e pequeno grupo.
const TXT = {
  org: uid('c0000000', 1),
  coord: uid('c1000000', 1),
  wf: uid('c2000000', 1),
  st: uid('c3000000', 1),
  v1: uid('c4000000', 1),
  v2: uid('c4000000', 2),
  group: uid('c9000000', 1),
  note1: uid('c5000000', 1),
  note2: uid('c5000000', 2),
  edited: uid('c5000000', 3),
};
function textsExport(): V1Export {
  return buildExport({
    organizations: [org(TXT.org, { name: 'Igreja\u0000 Nova', createdAt: null })],
    users: [user(TXT.coord, TXT.org, 'coordinator', 'coord@nova.org', { name: '  ' })],
    workflows: [workflow(TXT.wf, TXT.org, { name: '   ' })],
    stages: [stage(TXT.st, TXT.wf, 0, { name: 'Etapa\u0000um' })],
    visitors: [
      visitor(TXT.v1, TXT.org, TXT.wf, TXT.st, {
        fullName: 'Ana\u0000Maria',
        phone: '9000-0001',
        invitedBy: '  Culto\u0000 jovem ',
        notes: 'Linha 1\u0000fim',
        groupId: TXT.group,
      }),
      visitor(TXT.v2, TXT.org, TXT.wf, TXT.st, { fullName: 'a'.repeat(300), phone: '+55 (11) 98888-7777' }),
    ],
    events: [
      event(TXT.note1, TXT.v1, 'note', T(3), { note: 'Oi\u0000', createdBy: TXT.coord }),
      event(TXT.note2, TXT.v1, 'note', T(4), { note: '   ' }),
      event(TXT.edited, TXT.v2, 'edited', T(5)),
    ],
  });
}

// ---------------------------------------------------------------------------
// Fixture de exemplo
// ---------------------------------------------------------------------------

describe('mapV1 com a fixture de exemplo', () => {
  const data = mapV1(SAMPLE, { now: NOW });

  it('gera cada linha com legacy_id da v1 e id derivado dele', () => {
    const notes = SAMPLE.events.filter((e) => e.type === 'note').map((e) => e.id);
    const events = SAMPLE.events.filter((e) => e.type !== 'note').map((e) => e.id);
    const expected: Record<MappedTable, string[]> = {
      organizations: SAMPLE.organizations.map((o) => o.id),
      users: SAMPLE.users.map((u) => u.id),
      workflows: SAMPLE.workflows.map((w) => w.id),
      stages: SAMPLE.stages.map((s) => s.id),
      visitors: SAMPLE.visitors.map((v) => v.id),
      notes,
      visitor_events: events,
    };
    for (const table of MAPPED_TABLES) {
      const rows: readonly { id: string; legacy_id: string }[] = data[table];
      expect(rows.map((r) => r.legacy_id), table).toEqual(expected[table]);
      for (const row of rows) expect(row.id).toBe(destinationId(table, row.legacy_id));
    }
    expect(data.counts).toEqual({
      organizations: { source: 1, mapped: 1 },
      users: { source: 3, mapped: 3, gestor: 1, acolhedor: 2 },
      workflows: { source: 2, mapped: 2, archived: 1 },
      stages: { source: 5, mapped: 5 },
      visitors: { source: 3, mapped: 3 },
      notes: { source: 1, mapped: 1 },
      visitor_events: {
        source: 7,
        mapped: 7,
        byType: { created: { source: 3, mapped: 3 }, moved: { source: 3, mapped: 3 }, edited: { source: 1, mapped: 1 } },
      },
    });
  });

  it('coordenador vira Gestor e líder e secretário viram Acolhedor, todos convidados e sem senha', () => {
    const orgId = destinationId('organizations', ORG);
    expect(data.users).toEqual(
      [
        [CARLA, 'Carla Coordenadora', 'carla@example.org', 'gestor'],
        [LUCAS, 'Lucas Líder', 'lucas@example.org', 'acolhedor'],
        [SARA, 'Sara Secretária', 'sara@example.org', 'acolhedor'],
      ].map(([legacyId, name, email, role]) => ({
        id: destinationId('users', legacyId!),
        organization_id: orgId,
        name,
        email,
        email_key: email,
        phone: null,
        role,
        status: 'invited',
        password_hash: null,
        legacy_id: legacyId,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
      })),
    );
  });

  it('Responsável é o criador quando ele era líder ou secretário; vazio para coordenador ou criador removido', () => {
    const [ana, bruno, clara] = [1, 2, 3].map((n) => byLegacy(data.visitors, VISITOR(n)));
    expect(ana).toEqual({
      id: destinationId('visitors', VISITOR(1)),
      organization_id: destinationId('organizations', ORG),
      workflow_id: destinationId('workflows', WF),
      stage_id: destinationId('stages', STAGE(2)),
      responsible_id: destinationId('users', LUCAS),
      created_by: destinationId('users', LUCAS),
      full_name: 'Ana Visitante',
      phone: '11900000001',
      email: null,
      address: null,
      first_visit_date: '2026-03-01',
      origin: 'Lucas',
      notes: 'Gosta de louvor.\nPrefere contato à noite.',
      stage_entered_at: '2026-03-04T21:15:30.250000Z',
      visible: true,
      import_id: null,
      legacy_id: VISITOR(1),
      created_at: '2026-03-02T00:10:00.000001Z',
      updated_at: '2026-03-05T11:00:00.000000Z',
    });
    expect(bruno).toMatchObject({ responsible_id: null, created_by: destinationId('users', CARLA), full_name: 'Bruno "Beto" Visitante', phone: null });
    expect(clara).toMatchObject({ responsible_id: null, created_by: null, phone: '11900000003', origin: 'Ministério de jovens' });
  });

  it('evento note vira nota sem marcação de contato, com autor e data da v1', () => {
    expect(data.notes).toEqual([
      {
        id: destinationId('notes', EVENT(3)),
        organization_id: destinationId('organizations', ORG),
        visitor_id: destinationId('visitors', VISITOR(1)),
        author_id: destinationId('users', LUCAS),
        author_name: 'Lucas Líder',
        body: 'Liguei e ela pediu para falar no domingo.',
        is_contact: false,
        channel: null,
        created_at: '2026-03-03T19:00:00.000000Z',
        edited_at: null,
        legacy_id: EVENT(3),
      },
    ]);
    expect(data.visitor_events.map((e) => e.legacy_id)).not.toContain(EVENT(3));
  });

  it('movimentações com posições e tipo das etapas atuais, status e entrada na etapa de origem', () => {
    const base = (n: number, visitorN: number) => ({
      id: destinationId('visitor_events', EVENT(n)),
      organization_id: destinationId('organizations', ORG),
      visitor_id: destinationId('visitors', VISITOR(visitorN)),
      origin: 'migracao' as const,
      from_responsible_name: null,
      to_responsible_name: null,
      legacy_id: EVENT(n),
    });
    const ev = (n: number) => byLegacy(data.visitor_events, EVENT(n));
    // Primeira visita (0) → Contato feito (1); a entrada na origem é o evento `created`.
    expect(ev(4)).toEqual({
      ...base(4, 1),
      type: 'moved',
      from_stage_id: destinationId('stages', STAGE(1)),
      to_stage_id: destinationId('stages', STAGE(2)),
      from_stage_name: 'Primeira visita',
      to_stage_name: 'Contato feito',
      from_position: 0,
      to_position: 1,
      to_kind: 'open',
      movement_status: 'avancou',
      from_stage_entered_at: '2026-03-02T00:10:00.000001Z',
      actor_id: destinationId('users', SARA),
      actor_name: 'Sara Secretária',
      created_at: '2026-03-04T21:15:30.250000Z',
    } satisfies VisitorEventRow);
    // Criado numa etapa já excluída: nome do evento, sem id, posição nem tipo.
    expect(ev(6)).toMatchObject({
      type: 'created',
      to_stage_id: null,
      to_stage_name: 'Etapa excluída',
      to_position: null,
      to_kind: null,
      movement_status: null,
      from_stage_entered_at: null,
    });
    // Da etapa excluída para Primeira visita (aberta): sem a posição de origem, o status fica vazio.
    expect(ev(7)).toMatchObject({
      from_stage_id: null,
      from_stage_name: 'Etapa excluída',
      from_position: null,
      to_stage_id: destinationId('stages', STAGE(1)),
      to_position: 0,
      to_kind: 'open',
      movement_status: null,
      from_stage_entered_at: '2026-03-08T15:00:00.000000Z',
      actor_id: destinationId('users', CARLA),
    });
    // Primeira visita → Integrado (concluído); a entrada na origem é a movimentação anterior.
    expect(ev(8)).toMatchObject({
      from_position: 0,
      to_position: 2,
      to_kind: 'done',
      movement_status: 'concluiu',
      from_stage_entered_at: '2026-03-15T10:00:00.000000Z',
    });
    // created e edited copiados com ator e data; criador removido fica sem ator.
    expect(ev(1)).toMatchObject({ type: 'created', to_stage_id: destinationId('stages', STAGE(5)), to_position: 0, to_kind: 'open', actor_id: null, actor_name: null });
    expect(ev(5)).toMatchObject({ type: 'edited', to_stage_id: null, from_stage_id: null, actor_id: destinationId('users', LUCAS), actor_name: 'Lucas Líder' });
  });

  it('preserva as datas, inclusive o arquivamento, e o workflow arquivado usa o próprio id no unique_slot', () => {
    expect(data.organizations[0]).toMatchObject({ name: 'Igreja Exemplo', created_at: '2025-01-10T12:00:00.000000Z' });
    const archived = byLegacy(data.workflows, WF_ARCHIVED);
    expect(archived).toMatchObject({
      name: 'Retiro de carnaval',
      name_key: 'retiro de carnaval',
      archived_at: '2026-03-20T18:30:00.500000Z',
      unique_slot: archived.id,
      created_by: null,
      created_at: '2026-02-01T09:00:00.000000Z',
    });
    expect(byLegacy(data.workflows, WF)).toMatchObject({ unique_slot: 'active', archived_at: null, created_by: destinationId('users', CARLA) });
    expect(data.stages.map((s) => [s.name, s.position, s.color, s.expected_days, s.kind])).toEqual([
      ['Primeira visita', 0, 'blue', 3, 'open'],
      ['Contato feito', 1, 'yellow', 7, 'open'],
      ['Integrado', 2, 'green', null, 'done'],
      ['Desistiu', 3, 'red', null, 'dropped'],
      ['Inscritos', 0, 'slate', null, 'open'],
    ]);
    const sourceDates = SAMPLE.events.map((e) => e.createdAt).toSorted();
    const mappedDates = [...data.notes, ...data.visitor_events].map((r) => r.created_at).toSorted();
    expect(mappedDates).toEqual(sourceDates);
  });

  it('avisa só o que mudou: etapas excluídas, status vazio e pequeno grupo', () => {
    expect(data.warnings.map(({ entity, legacyId, code }) => ({ entity, legacyId, code }))).toEqual([
      { entity: 'event', legacyId: EVENT(6), code: 'event_stage_missing' },
      { entity: 'event', legacyId: EVENT(7), code: 'event_stage_missing' },
      { entity: 'event', legacyId: EVENT(7), code: 'event_status_unknown' },
      { entity: 'organization', legacyId: ORG, code: 'visitor_group_dropped' },
    ]);
    // As mensagens não levam dado pessoal.
    const text = JSON.stringify(data.warnings);
    for (const personal of ['Ana', 'Lucas', 'lucas@example.org', '90000', 'Liguei']) expect(text).not.toContain(personal);
  });

  it('mesma entrada dá a mesma saída; outro `now` muda só as datas dos usuários', () => {
    expect(mapV1(structuredClone(SAMPLE), { now: NOW })).toEqual(data);
    const later = mapV1(SAMPLE, { now: new Date('2027-01-01T00:00:00.000Z') });
    expect(later.users.map((u) => u.created_at)).toEqual(['2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z']);
    expect({ ...later, users: [] }).toEqual({ ...data, users: [] });
    expect(later.users.map((u) => u.id)).toEqual(data.users.map((u) => u.id));
  });
});

describe('ids de destino', () => {
  it('uuidV5 segue a RFC (vetor conhecido do namespace DNS)', () => {
    expect(uuidV5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
  });

  it('dependem da tabela e do id da v1 (sem diferenciar maiúsculas), e não repetem o id da v1', () => {
    expect(destinationId('visitors', VISITOR(1))).toBe(destinationId('visitors', VISITOR(1).toUpperCase()));
    expect(destinationId('visitors', VISITOR(1))).not.toBe(destinationId('notes', VISITOR(1)));
    expect(destinationId('visitors', VISITOR(1))).not.toBe(VISITOR(1));
    expect(destinationId('users', CARLA)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

// ---------------------------------------------------------------------------
// Exports montados à mão
// ---------------------------------------------------------------------------

describe('mapV1: usuários e referências', () => {
  const data = mapV1(duplicateEmailExport(), { now: NOW });
  const userId = (legacyId: string) => destinationId('users', legacyId);

  it('e-mail repetido sem diferenciar maiúsculas: uma conta só (Gestor primeiro, depois o menor id)', () => {
    expect(data.users.map((u) => [u.legacy_id, u.role, u.email, u.email_key])).toEqual([
      [DUP.coordA, 'gestor', 'Ana@Igreja.org', 'ana@igreja.org'],
      [DUP.leaderA, 'acolhedor', 'joao@igreja.org', 'joao@igreja.org'],
    ]);
    expect(data.counts.users).toEqual({ source: 6, mapped: 2, gestor: 1, acolhedor: 1 });
  });

  it('na mesma organização, as referências do repetido apontam para a conta que ficou', () => {
    expect(byLegacy(data.visitors, DUP.vA)).toMatchObject({ responsible_id: userId(DUP.leaderA), created_by: userId(DUP.leaderA) });
    expect(byLegacy(data.visitor_events, DUP.eACreated)).toMatchObject({ actor_id: userId(DUP.leaderA), actor_name: 'Pessoa 03' });
    expect(byLegacy(data.workflows, DUP.wfA).created_by).toBe(userId(DUP.leaderA));
  });

  it('sem conta na organização do registro, as referências ficam vazias e os nomes da v1 ficam', () => {
    expect(byLegacy(data.workflows, DUP.wfB).created_by).toBeNull();
    expect(byLegacy(data.visitors, DUP.vB)).toMatchObject({ responsible_id: null, created_by: null });
    expect(byLegacy(data.notes, DUP.eBNote)).toMatchObject({ author_id: null, author_name: 'Pessoa 04', body: 'Liguei.' });
    // Líder que trocou de organização: a movimentação fica com o nome dele e sem ator.
    expect(byLegacy(data.visitor_events, DUP.eAMoved)).toMatchObject({
      actor_id: null,
      actor_name: 'Pessoa 05',
      movement_status: 'concluiu',
      from_stage_entered_at: T(2),
    });
  });

  it('cada decisão sai nos avisos, sem dado pessoal', () => {
    expect(warningsOf(data, DUP.secretaryA)).toEqual([{ entity: 'user', code: 'user_duplicate_email' }]);
    expect(warningsOf(data, DUP.leaderB)).toEqual([
      { entity: 'user', code: 'user_duplicate_email' },
      { entity: 'user', code: 'user_reference_cleared' },
    ]);
    expect(warningsOf(data, DUP.movedAway)).toEqual([
      { entity: 'user', code: 'user_organization_not_exported' },
      { entity: 'user', code: 'user_reference_cleared' },
    ]);
    expect(warningsOf(data, DUP.idle)).toEqual([{ entity: 'user', code: 'user_not_involved' }]);
    expect(warningsOf(data, DUP.orgB)).toEqual([{ entity: 'organization', code: 'organization_without_gestor' }]);
    const cleared = data.warnings.find((w) => w.legacyId === DUP.leaderB && w.code === 'user_reference_cleared');
    // workflow, Responsável e criador do card, evento created e nota
    expect(cleared?.message).toContain(`5 referência(s)`);
    expect(cleared?.message).toContain(DUP.orgB);
    expect(JSON.stringify(data.warnings)).not.toMatch(/igreja\.org|Pessoa/i);
  });
});

describe('mapV1: workflows, etapas e movimentações', () => {
  const data = mapV1(stagesExport(), { now: NOW });
  const stageRow = (legacyId: string) => byLegacy(data.stages, legacyId);
  const ev = (legacyId: string) => byLegacy(data.visitor_events, legacyId);

  it('nome repetido só entre ativos ganha sufixo; o arquivado mantém o nome', () => {
    expect(data.workflows.map((w) => [w.legacy_id, w.name, w.name_key, w.unique_slot === 'active'])).toEqual([
      [STG.wf1, 'Visitantes', 'visitantes', true],
      [STG.wf2, 'visitantes (2)', 'visitantes (2)', true],
      [STG.wf3, 'Visitantes', 'visitantes', false],
    ]);
    expect(byLegacy(data.workflows, STG.wf3)).toMatchObject({ archived_at: T(5, 500000) });
    expect(warningsOf(data, STG.wf2)).toEqual([{ entity: 'workflow', code: 'name_renamed' }]);
  });

  it('posições recompactadas na ordem da v1, cor na paleta, prazo de 1 a 365 e nome único no workflow', () => {
    expect([STG.inicio, STG.inicioDup, STG.fim].map(stageRow).map((s) => [s.name, s.name_key, s.position, s.color, s.expected_days, s.kind])).toEqual([
      ['Início', 'início', 0, 'slate', 365, 'open'],
      ['INÍCIO (2)', 'início (2)', 1, 'green', null, 'open'],
      ['Fim', 'fim', 2, 'blue', 365, 'done'],
    ]);
    expect(warningsOf(data, STG.inicio)).toEqual([
      { entity: 'stage', code: 'stage_color_fallback' },
      { entity: 'stage', code: 'stage_expected_days_adjusted' },
    ]);
    expect(warningsOf(data, STG.inicioDup)).toEqual([
      { entity: 'stage', code: 'name_renamed' },
      { entity: 'stage', code: 'stage_expected_days_adjusted' },
    ]);
    expect(warningsOf(data, STG.fim)).toEqual([]);
  });

  it('status e posições pelas etapas atuais; sem evento created, a entrada na origem é a criação do card', () => {
    expect(ev(STG.m1)).toMatchObject({
      from_position: 2,
      to_position: 1,
      to_kind: 'open',
      to_stage_name: 'INÍCIO',
      movement_status: 'retrocedeu',
      from_stage_entered_at: T(2, 1),
    });
    expect(warningsOf(data, STG.m1)).toEqual([]);
  });

  it('etapa de outro workflow ou excluída: ids vazios; destino concluído decide o status sozinho', () => {
    expect(ev(STG.m2)).toMatchObject({
      from_stage_id: destinationId('stages', STG.inicioDup),
      to_stage_id: null,
      to_stage_name: 'Outra',
      to_position: null,
      to_kind: null,
      movement_status: null,
      from_stage_entered_at: T(3),
    });
    expect(warningsOf(data, STG.m2)).toEqual([
      { entity: 'event', code: 'event_stage_missing' },
      { entity: 'event', code: 'event_status_unknown' },
    ]);
    // Sem nome no evento, o destino leva o nome atual da etapa.
    expect(ev(STG.m3)).toMatchObject({
      from_stage_id: null,
      from_stage_name: 'Antiga',
      from_position: null,
      to_stage_id: destinationId('stages', STG.fim),
      to_stage_name: 'Fim',
      to_kind: 'done',
      movement_status: 'concluiu',
      from_stage_entered_at: T(4),
    });
    expect(warningsOf(data, STG.m3)).toEqual([{ entity: 'event', code: 'event_stage_missing' }]);
  });

  it('card criado depois da movimentação (dado incoerente): entrada na origem vazia', () => {
    expect(ev(STG.m4)).toMatchObject({ movement_status: 'retrocedeu', from_stage_entered_at: null, created_at: T(8) });
    expect(warningsOf(data, STG.m4)).toEqual([{ entity: 'event', code: 'event_stage_entered_unknown' }]);
  });
});

describe('mapV1: textos e telefones', () => {
  const data = mapV1(textsExport(), { now: NOW });

  it('U+0000 vira espaço nos nomes e U+FFFD nos textos livres; nenhum sobra', () => {
    expect(data.organizations[0]).toMatchObject({ name: 'Igreja Nova', created_at: NOW.toISOString() });
    expect(data.stages[0]).toMatchObject({ name: 'Etapa um', name_key: 'etapa um' });
    expect(byLegacy(data.visitors, TXT.v1)).toMatchObject({
      full_name: 'Ana Maria',
      origin: 'Culto\uFFFD jovem',
      notes: 'Telefone da v1: 9000-0001\nLinha 1\uFFFDfim',
      phone: null,
    });
    expect(byLegacy(data.notes, TXT.note1).body).toBe('Oi\uFFFD');
    expect(JSON.stringify(data)).not.toContain('\\u0000');
    expect(warningsOf(data, TXT.v1)).toEqual([
      { entity: 'visitor', code: 'visitor_phone_moved_to_notes' },
      { entity: 'visitor', code: 'text_nul' },
      { entity: 'visitor', code: 'text_nul' },
      { entity: 'visitor', code: 'text_nul' },
    ]);
  });

  it('telefone válido fica só com dígitos; nome longo é cortado no tamanho da coluna', () => {
    expect(byLegacy(data.visitors, TXT.v2)).toMatchObject({ phone: '5511988887777', full_name: 'a'.repeat(255), notes: null });
    expect(warningsOf(data, TXT.v2)).toEqual([{ entity: 'visitor', code: 'text_truncated' }]);
  });

  it('texto obrigatório vazio recebe o texto padrão; nota sem autor fica com "Usuário removido"', () => {
    expect(data.users[0]?.name).toBe(PLACEHOLDERS.userName);
    expect(data.workflows[0]).toMatchObject({ name: PLACEHOLDERS.workflowName, name_key: 'workflow sem nome' });
    expect(byLegacy(data.notes, TXT.note2)).toMatchObject({ body: PLACEHOLDERS.emptyNote, author_id: null, author_name: PLACEHOLDERS.removedUser });
    expect(byLegacy(data.visitor_events, TXT.edited)).toMatchObject({ type: 'edited', actor_id: null, actor_name: null });
    expect(warningsOf(data, TXT.org)).toEqual([
      { entity: 'organization', code: 'text_nul' },
      { entity: 'organization', code: 'visitor_group_dropped' },
    ]);
  });
});

describe('mapV1 com export sem integridade', () => {
  it('lança MapV1Error em vez de adivinhar a referência que falta', () => {
    const broken = structuredClone(SAMPLE);
    broken.visitors[0]!.workflowId = 'b2b2b2b2-0000-4000-8000-0000000000ff';
    expect(() => mapV1(broken, { now: NOW })).toThrow(MapV1Error);
  });
});

// ---------------------------------------------------------------------------
// Schema real de destino
// ---------------------------------------------------------------------------

async function insertAll(db: PGlite, data: MappedData): Promise<Record<MappedTable, number>> {
  const inserted = {} as Record<MappedTable, number>;
  for (const table of MAPPED_TABLES) {
    inserted[table] = 0;
    const rows: readonly object[] = data[table];
    for (const row of rows) {
      const columns = Object.keys(row);
      const params = columns.map((_, i) => `$${i + 1}`).join(', ');
      const result = await db.query(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${params}) ON CONFLICT (legacy_id) DO NOTHING`,
        Object.values(row),
      );
      inserted[table] += result.affectedRows ?? 0;
    }
  }
  return inserted;
}

/** Referências sem chave estrangeira no DDL: cada consulta conta as linhas que apontam para fora. */
const ORPHANS: Record<string, string> = {
  'stages.organization_id': `SELECT count(*)::int AS n FROM stages s JOIN workflows w ON w.id = s.workflow_id
    WHERE s.organization_id <> w.organization_id`,
  'visitors.organization_id': `SELECT count(*)::int AS n FROM visitors v JOIN workflows w ON w.id = v.workflow_id
    WHERE v.organization_id <> w.organization_id`,
  'visitors.stage_id': `SELECT count(*)::int AS n FROM visitors v JOIN stages s ON s.id = v.stage_id WHERE s.workflow_id <> v.workflow_id`,
  'visitors.responsible_id': `SELECT count(*)::int AS n FROM visitors v WHERE v.responsible_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM users u WHERE u.id = v.responsible_id AND u.organization_id = v.organization_id)`,
  'visitors.created_by': `SELECT count(*)::int AS n FROM visitors v WHERE v.created_by IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM users u WHERE u.id = v.created_by AND u.organization_id = v.organization_id)`,
  'workflows.created_by': `SELECT count(*)::int AS n FROM workflows w WHERE w.created_by IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM users u WHERE u.id = w.created_by AND u.organization_id = w.organization_id)`,
  'notes.visitor_id': `SELECT count(*)::int AS n FROM notes n WHERE NOT EXISTS
    (SELECT 1 FROM visitors v WHERE v.id = n.visitor_id AND v.organization_id = n.organization_id)`,
  'notes.author_id': `SELECT count(*)::int AS n FROM notes n WHERE n.author_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM users u WHERE u.id = n.author_id AND u.organization_id = n.organization_id)`,
  'visitor_events.visitor_id': `SELECT count(*)::int AS n FROM visitor_events e WHERE NOT EXISTS
    (SELECT 1 FROM visitors v WHERE v.id = e.visitor_id AND v.organization_id = e.organization_id)`,
  'visitor_events.actor_id': `SELECT count(*)::int AS n FROM visitor_events e WHERE e.actor_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM users u WHERE u.id = e.actor_id AND u.organization_id = e.organization_id)`,
  'visitor_events.stages': `SELECT count(*)::int AS n FROM visitor_events e JOIN visitors v ON v.id = e.visitor_id
    WHERE (e.from_stage_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM stages s WHERE s.id = e.from_stage_id AND s.workflow_id = v.workflow_id))
       OR (e.to_stage_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM stages s WHERE s.id = e.to_stage_id AND s.workflow_id = v.workflow_id))`,
};

describe('linhas gravadas no schema de destino (migrations reais no PGlite)', () => {
  let db: PGlite;
  const sources = { fixture: SAMPLE, duplicateEmail: duplicateEmailExport(), stages: stagesExport(), texts: textsExport() };
  const mapped = Object.values(sources).map((e) => mapV1(e, { now: NOW }));

  beforeAll(async () => {
    db = await PGlite.create();
    await migrate(db, { dialect: 'postgres', migrations: await loadMigrations() });
  });
  afterAll(async () => {
    await db.close();
  });

  it('FKs, CHECKs e UNIQUEs aceitam todas as linhas, e nenhuma referência aponta para fora', async () => {
    for (const data of mapped) {
      const inserted = await insertAll(db, data);
      expect(inserted).toEqual(Object.fromEntries(MAPPED_TABLES.map((t) => [t, data[t].length])));
    }
    const orphans: Record<string, number> = {};
    for (const [label, sql] of Object.entries(ORPHANS)) {
      orphans[label] = (await db.query<{ n: number }>(sql)).rows[0]!.n;
    }
    expect(orphans).toEqual(Object.fromEntries(Object.keys(ORPHANS).map((label) => [label, 0])));
  });

  it('gravar de novo com ON CONFLICT (legacy_id) DO NOTHING não insere nada', async () => {
    for (const source of Object.values(sources)) {
      // Novo mapeamento do mesmo export (outro `now`): mesmos ids e legacy_id, nada entra.
      const again = mapV1(source, { now: new Date('2027-01-01T00:00:00.000Z') });
      expect(await insertAll(db, again)).toEqual(Object.fromEntries(MAPPED_TABLES.map((t) => [t, 0])));
    }
    const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM visitor_events');
    expect(rows[0]!.n).toBe(mapped.reduce((sum, d) => sum + d.visitor_events.length, 0));
  });

  it('o banco guarda as datas com os microssegundos do export', async () => {
    const { rows } = await db.query<{ legacy_id: string; created_at: string; stage_entered_at: string; first_visit_date: string }>(
      `SELECT legacy_id::text,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
              to_char(stage_entered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS stage_entered_at,
              first_visit_date::text AS first_visit_date
         FROM visitors WHERE organization_id = $1 ORDER BY legacy_id`,
      [destinationId('organizations', ORG)],
    );
    expect(rows).toEqual(
      SAMPLE.visitors.map((v) => ({
        legacy_id: v.id,
        created_at: v.createdAt,
        stage_entered_at: v.stageEnteredAt,
        first_visit_date: v.firstVisitDate,
      })),
    );
  });
});
