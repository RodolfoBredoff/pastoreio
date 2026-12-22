// Sanidade do modelo de referência (reference.testutil.ts) e do gerador de cenários
// (arbitraries.testutil.ts) da tarefa 14.2. Os números esperados foram calculados à mão a partir
// das definições do design; nada aqui compara com `computeReport` (isso é a Property 25).
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { movementStatus } from '../movement';
import type { Actor } from '../policy';
import { reportScenarioArb, type ReportScenarioOptions } from './arbitraries.testutil';
import type { ReportContact, ReportData, ReportMovement, ReportStage, ReportVisitor } from './compute';
import { resolvePeriod, type Period } from './periods';
import { referenceReport, referenceSubperiods, saoPauloDateOf, saoPauloDayStart } from './reference.testutil';

/** Instante no relógio de São Paulo (-03:00, sem horário de verão desde 2019). */
const sp = (date: string, time = '12:00') => new Date(`${date}T${time}:00.000-03:00`);
const utc = (iso: string) => new Date(iso);

const STAGES: ReportStage[] = [
  { id: 's0', workflowId: 'w1', name: 'Primeira visita', position: 0, kind: 'open', expectedDays: 3 },
  { id: 's1', workflowId: 'w1', name: 'Retorno', position: 1, kind: 'open', expectedDays: null },
  { id: 's2', workflowId: 'w1', name: 'Integrado', position: 2, kind: 'done', expectedDays: null },
  { id: 's3', workflowId: 'w1', name: 'Desistiu', position: 3, kind: 'dropped', expectedDays: null },
  { id: 't0', workflowId: 'w2', name: 'Contato', position: 0, kind: 'open', expectedDays: 2 },
];
const USERS = [
  { id: 'g', name: 'Gina' },
  { id: 'a2', name: 'Bruno' },
  { id: 'a1', name: 'Ana' },
];
const gestor: Actor = { userId: 'g', orgId: 'o', role: 'gestor' };
const ana: Actor = { userId: 'a1', orgId: 'o', role: 'acolhedor' };

function visitor(id: string, over: Partial<ReportVisitor>): ReportVisitor {
  return {
    id,
    workflowId: 'w1',
    stageId: 's0',
    responsibleId: null,
    tagIds: [],
    firstVisitDate: '2026-12-10',
    stageEnteredAt: sp('2026-12-10'),
    ...over,
  };
}

function move(
  id: string,
  visitorId: string,
  from: string,
  to: ReportStage,
  fromEnteredAt: Date,
  createdAt: Date,
  actorId: string | null,
): ReportMovement {
  const fromStage = STAGES.find((s) => s.id === from);
  if (fromStage === undefined) throw new Error(`etapa ${from} não existe`);
  return {
    id,
    visitorId,
    fromStageId: from,
    toPosition: to.position,
    toKind: to.kind,
    movementStatus: movementStatus(fromStage, to),
    fromStageEnteredAt: fromEnteredAt,
    actorId,
    createdAt,
  };
}

function contact(id: string, visitorId: string, authorId: string | null, createdAt: Date): ReportContact {
  return { id, visitorId, authorId, createdAt };
}

const [, S1, S2, S3] = STAGES as [ReportStage, ReportStage, ReportStage, ReportStage];

// Organização de exemplo em dezembro de 2026. Horas na etapa de origem entre parênteses.
const DATA: ReportData = {
  stages: STAGES,
  users: USERS,
  visitors: [
    visitor('v1', { stageId: 's1', responsibleId: 'a1', tagIds: ['tA'], firstVisitDate: '2026-12-10', stageEnteredAt: sp('2026-12-12') }),
    visitor('v2', { stageId: 's0', responsibleId: 'a2', firstVisitDate: '2026-12-20', stageEnteredAt: sp('2026-12-20', '09:00') }),
    visitor('v3', { stageId: 's2', responsibleId: null, firstVisitDate: '2026-11-25', stageEnteredAt: sp('2026-12-05') }),
    visitor('v4', { stageId: 's3', responsibleId: 'a1', tagIds: ['tB'], firstVisitDate: '2026-12-28', stageEnteredAt: sp('2026-12-29', '00:00') }),
    visitor('v5', { stageId: 's0', responsibleId: 'a1', firstVisitDate: '2026-12-31', stageEnteredAt: sp('2026-12-31', '08:00') }),
  ],
  movements: [
    move('m1', 'v1', 's0', S1, sp('2026-12-10', '10:00'), sp('2026-12-12'), 'a1'), // avançou (50 h)
    move('m2', 'v3', 's1', S2, sp('2026-11-30'), sp('2026-12-05'), 'g'), // concluiu (120 h)
    move('m3', 'v4', 's2', S3, sp('2026-12-28', '20:00'), sp('2026-12-29', '00:00'), 'x'), // encerrou (4 h), autor removido
    move('m4', 'v3', 's0', S1, sp('2026-11-25'), sp('2026-11-30'), 'a2'), // fora do Período
    move('m5', 'v4', 's0', S2, sp('2026-12-28'), sp('2026-12-28', '20:00'), 'a1'), // concluiu (8 h)
  ],
  contacts: [
    contact('c1', 'v1', 'a1', sp('2026-12-10', '18:00')), // primeiro de v1: 0,75 dia
    contact('c2', 'v1', 'g', sp('2026-12-11', '00:00')),
    contact('c3', 'v2', 'a1', sp('2026-12-29', '00:00')), // primeiro de v2: 9 dias; Ana não é a Responsável
    contact('c4', 'v3', null, sp('2026-12-01')), // autor removido sem id; v3 não está na coorte
    contact('c5', 'v4', 'a2', sp('2026-12-27')), // antes da primeira visita: atraso 0
    contact('c6', 'v5', 'g', utc('2027-01-01T03:00:00.000Z')), // 00:00 de 01/01 em São Paulo: fora
  ],
};
const DEC: Period = { preset: 'month', from: '2026-12-01', to: '2026-12-31' };
const NOW = sp('2026-12-31');

describe('modelo de referência: calendário de São Paulo', () => {
  it('acha o primeiro instante do dia, inclusive nos dias de troca do horário de verão', () => {
    const expected: [string, string][] = [
      ['2026-12-10', '2026-12-10T03:00:00.000Z'],
      ['2017-10-15', '2017-10-15T03:00:00.000Z'], // 00:00 não existiu: o dia começou à 01:00 (-02)
      ['2017-10-16', '2017-10-16T02:00:00.000Z'],
      ['2018-02-17', '2018-02-17T02:00:00.000Z'], // dia de 25 h
      ['2018-02-18', '2018-02-18T03:00:00.000Z'],
      ['2018-11-04', '2018-11-04T03:00:00.000Z'],
      ['2018-11-05', '2018-11-05T02:00:00.000Z'],
      ['2019-02-16', '2019-02-16T02:00:00.000Z'],
      ['2019-02-17', '2019-02-17T03:00:00.000Z'],
      ['2026-01-01', '2026-01-01T03:00:00.000Z'],
    ];
    for (const [date, iso] of expected) {
      const start = saoPauloDayStart(date);
      expect(new Date(start).toISOString(), date).toBe(iso);
      expect(saoPauloDateOf(start)).toBe(date);
      expect(saoPauloDateOf(start - 1) < date).toBe(true);
    }
    expect(() => saoPauloDayStart('2026-02-29')).toThrow(RangeError);
  });

  it('monta os baldes por dia, semana ISO cortada ou mês', () => {
    expect(referenceSubperiods({ preset: 'week', from: '2025-12-29', to: '2026-01-04' }).map((b) => b.from)).toEqual([
      '2025-12-29',
      '2025-12-30',
      '2025-12-31',
      '2026-01-01',
      '2026-01-02',
      '2026-01-03',
      '2026-01-04',
    ]);
    expect(referenceSubperiods(DEC)).toEqual([
      { from: '2026-12-01', to: '2026-12-06' },
      { from: '2026-12-07', to: '2026-12-13' },
      { from: '2026-12-14', to: '2026-12-20' },
      { from: '2026-12-21', to: '2026-12-27' },
      { from: '2026-12-28', to: '2026-12-31' },
    ]);
    expect(referenceSubperiods({ preset: 'custom', from: '2024-01-15', to: '2024-03-10' })).toEqual([
      { from: '2024-01-15', to: '2024-01-31' },
      { from: '2024-02-01', to: '2024-02-29' },
      { from: '2024-03-01', to: '2024-03-10' },
    ]);
    expect(referenceSubperiods({ preset: 'year', from: '2026-01-01', to: '2026-12-31' })).toHaveLength(12);
  });
});

describe('modelo de referência: exemplos calculados à mão', () => {
  it('relatório do Gestor sobre todos os dados', () => {
    expect(referenceReport(DATA, { period: DEC }, gestor, NOW)).toEqual({
      period: DEC,
      empty: false,
      participants: 5, // v1, v2, v4 e v5 (coorte) e v3 (m2 e c4)
      newVisitors: 4,
      visitorsByStage: [
        { stageId: 's0', workflowId: 'w1', name: 'Primeira visita', position: 0, count: 2 },
        { stageId: 's1', workflowId: 'w1', name: 'Retorno', position: 1, count: 1 },
        { stageId: 's2', workflowId: 'w1', name: 'Integrado', position: 2, count: 1 },
        { stageId: 's3', workflowId: 'w1', name: 'Desistiu', position: 3, count: 1 },
        { stageId: 't0', workflowId: 'w2', name: 'Contato', position: 0, count: 0 },
      ],
      movementsByStatus: { avancou: 1, retrocedeu: 0, concluiu: 2, encerrou: 1 },
      movementsTotal: 4,
      newBySubperiod: [
        { from: '2026-12-01', to: '2026-12-06', count: 0 },
        { from: '2026-12-07', to: '2026-12-13', count: 1 },
        { from: '2026-12-14', to: '2026-12-20', count: 1 },
        { from: '2026-12-21', to: '2026-12-27', count: 0 },
        { from: '2026-12-28', to: '2026-12-31', count: 2 },
      ],
      returnRate: { count: 2, percent: 50 }, // v1 (etapa 1) e v4 (etapa 3)
      integrationRate: { count: 1, percent: 25 }, // v4 por m5
      dropoutRate: { count: 1, percent: 25 }, // v4 pela etapa atual
      contacts: {
        total: 5,
        medianDaysToFirstContact: 0.8, // mediana de 0, 0,75 e 9 dias
        firstContactWithin7Days: { count: 2, percent: 50 },
      },
      averageDaysByStage: [
        { stageId: 's0', name: 'Primeira visita', movements: 2, averageDays: 29 / 24 }, // (50 h + 8 h) / 2
        { stageId: 's1', name: 'Retorno', movements: 1, averageDays: 5 },
        { stageId: 's2', name: 'Integrado', movements: 1, averageDays: 1 / 6 },
      ],
      overdue: 1, // v2: 11 dias na etapa com prazo de 3
      byResponsible: [
        { userId: 'a1', name: 'Ana', assigned: 3, contacts: 2, movements: 2, overdue: 0 },
        { userId: 'a2', name: 'Bruno', assigned: 1, contacts: 1, movements: 0, overdue: 1 },
        { userId: 'g', name: 'Gina', assigned: 0, contacts: 1, movements: 1, overdue: 0 },
        { userId: 'x', name: null, assigned: 0, contacts: 0, movements: 1, overdue: 0 },
        { userId: null, name: null, assigned: 1, contacts: 1, movements: 0, overdue: 0 },
      ],
    });
  });

  it('relatório da Acolhedora: só os visitantes dela e só o que ela fez', () => {
    const r = referenceReport(DATA, { period: DEC }, ana, NOW);
    expect(r).toMatchObject({
      empty: false,
      participants: 3,
      newVisitors: 3, // v1, v4 e v5
      movementsByStatus: { avancou: 1, retrocedeu: 0, concluiu: 1, encerrou: 0 }, // m1 e m5
      movementsTotal: 2,
      returnRate: { count: 2, percent: (2 * 100) / 3 },
      integrationRate: { count: 1, percent: 100 / 3 },
      dropoutRate: { count: 1, percent: 100 / 3 },
      contacts: {
        total: 2, // c1 e c3 (c3 em v2, que hoje é de outro Responsável)
        medianDaysToFirstContact: 0.8, // só v1; o contato em v4 é de outra pessoa
        firstContactWithin7Days: { count: 1, percent: 100 / 3 },
      },
      averageDaysByStage: [{ stageId: 's0', name: 'Primeira visita', movements: 2, averageDays: 29 / 24 }],
      overdue: 0,
      byResponsible: null,
    });
    expect(r.visitorsByStage.map((s) => s.count)).toEqual([1, 1, 0, 1, 0]);
    expect(r.newBySubperiod.map((b) => b.count)).toEqual([0, 1, 0, 0, 2]);
    // O filtro de Responsável não muda nada para ela, e o Gestor que filtra por ela vê o mesmo.
    expect(referenceReport(DATA, { period: DEC, responsibleId: 'a2' }, ana, NOW)).toEqual(r);
    expect({ ...referenceReport(DATA, { period: DEC, responsibleId: 'a1' }, gestor, NOW), byResponsible: null }).toEqual(r);
  });

  it('filtros de Tags e de Workflow valem para V, contatos e movimentações', () => {
    const tagB = referenceReport(DATA, { period: DEC, tagIds: ['tB'] }, gestor, NOW);
    expect([tagB.newVisitors, tagB.participants, tagB.contacts.total, tagB.movementsTotal]).toEqual([1, 1, 1, 2]);
    const none = referenceReport(DATA, { period: DEC, workflowId: 'w2' }, gestor, NOW);
    expect(none.empty).toBe(true);
    expect(none.visitorsByStage).toEqual([{ stageId: 't0', workflowId: 'w2', name: 'Contato', position: 0, count: 0 }]);
    expect(none.byResponsible?.map((row) => [row.userId, row.assigned + row.contacts + row.movements])).toEqual([
      ['a1', 0],
      ['a2', 0],
      ['g', 0],
      [null, 0],
    ]);
    expect(none.returnRate).toEqual({ count: 0, percent: null });
    expect(none.contacts.medianDaysToFirstContact).toBeNull();
  });

  it('o Período segue o relógio de São Paulo nos dias de 23 h e de 25 h', () => {
    const totalOn = (day: string, instants: string[]) => {
      const contacts = instants.map((iso, i) => contact(`k${i}`, 'd', 'g', utc(iso)));
      const data: ReportData = { ...DATA, visitors: [visitor('d', { firstVisitDate: day })], contacts, movements: [] };
      return referenceReport(data, { period: { preset: 'custom', from: day, to: day } }, gestor, NOW).contacts.total;
    };
    // 2018-11-04: de 03:00Z (01:00, -02) até 02:00Z do dia seguinte.
    expect(
      totalOn('2018-11-04', [
        '2018-11-04T02:59:59.999Z',
        '2018-11-04T03:00:00.000Z',
        '2018-11-05T01:59:59.999Z',
        '2018-11-05T02:00:00.000Z',
      ]),
    ).toBe(2);
    // 2019-02-16: de 02:00Z (00:00, -02) até 03:00Z do dia seguinte.
    expect(
      totalOn('2019-02-16', [
        '2019-02-16T01:59:59.999Z',
        '2019-02-16T02:00:00.000Z',
        '2019-02-17T02:59:59.999Z',
        '2019-02-17T03:00:00.000Z',
      ]),
    ).toBe(2);
  });

  it('o atraso até o primeiro contato conta do primeiro instante do dia em São Paulo, com limite de 7 × 24 h', () => {
    const within = (day: string, contactAt: string[]) => {
      const visitors = contactAt.map((_, i) => visitor(`d${i}`, { firstVisitDate: day }));
      const contacts = contactAt.map((iso, i) => contact(`k${i}`, `d${i}`, 'g', utc(iso)));
      const period: Period = { preset: 'custom', from: day, to: shiftMonth(day) };
      const r = referenceReport({ ...DATA, visitors, contacts, movements: [] }, { period }, gestor, NOW);
      return [r.contacts.firstContactWithin7Days.count, r.contacts.medianDaysToFirstContact];
    };
    // 2018-11-04 começou às 03:00Z: 7 × 24 h depois é 2018-11-11T03:00Z.
    expect(within('2018-11-04', ['2018-11-04T03:00:00.000Z', '2018-11-11T03:00:00.000Z', '2018-11-11T03:00:00.001Z'])).toEqual([2, 7]);
    // 2019-02-16 começou às 02:00Z: 7 × 24 h depois é 2019-02-23T02:00Z.
    expect(within('2019-02-16', ['2019-02-16T02:00:00.000Z', '2019-02-23T02:00:00.000Z', '2019-02-23T02:00:00.001Z'])).toEqual([2, 7]);
  });
});

/** Mesma data um mês depois (só para os exemplos acima, no meio do mês). */
function shiftMonth(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

function expectUniqueIds(items: readonly { id: string }[], what: string): void {
  expect(new Set(items.map((item) => item.id)).size, `ids repetidos em ${what}`).toBe(items.length);
}

describe('gerador de cenários de relatório', () => {
  // Teste de sanidade do gerador (não é uma das Correctness Properties): os dados gerados são
  // coerentes e o modelo de referência roda sobre eles.
  it('gera dados com ids únicos, referências válidas e Períodos de resolvePeriod', async () => {
    const optionsArb: fc.Arbitrary<ReportScenarioOptions> = fc.record({
      maxVisitors: fc.constantFrom(undefined, 5, 30),
      actorRole: fc.constantFrom(undefined, 'gestor', 'acolhedor'),
      avoidReassignedContacts: fc.boolean(),
      includeIncompleteMovements: fc.boolean(),
    });
    const arb = optionsArb.chain((options) => reportScenarioArb(options).map((scenario) => ({ options, scenario })));
    await fc.assert(
      fc.property(arb, ({ options, scenario }) => {
        const { org, data, filters, actor, now } = scenario;
        for (const [list, what] of [
          [data.visitors, 'visitantes'],
          [data.stages, 'etapas'],
          [data.movements, 'movimentações'],
          [data.contacts, 'contatos'],
          [data.users, 'usuários'],
        ] as const) {
          expectUniqueIds(list, what);
        }
        expect(data.visitors.length).toBeLessThanOrEqual(options.maxVisitors ?? 30);
        const userIds = data.users.map((u) => u.id);
        expect(userIds).toEqual([...org.gestorIds, ...org.acolhedorIds]);
        expect(org.removedUserIds.some((id) => userIds.includes(id))).toBe(false);
        const authors = [...userIds, ...org.removedUserIds, null];

        // Ator e `now`.
        expect(actor.orgId).toBe(org.orgId);
        expect(actor.role === 'gestor' ? org.gestorIds : org.acolhedorIds).toContain(actor.userId);
        if (options.actorRole !== undefined) expect(actor.role).toBe(options.actorRole);

        // Etapas: posições 0..n-1 por workflow; etapas excluídas fora de `data.stages`.
        for (const workflowId of org.workflowIds) {
          const positions = data.stages.filter((s) => s.workflowId === workflowId).map((s) => s.position);
          expect([...positions].sort((a, b) => a - b)).toEqual(positions.map((_, i) => i));
        }
        expect(org.deletedStages.some((d) => data.stages.some((s) => s.id === d.id))).toBe(false);
        const anyStage = [...data.stages, ...org.deletedStages];

        const visitorById = new Map(data.visitors.map((v) => [v.id, v]));
        for (const v of data.visitors) {
          const stage = data.stages.find((s) => s.id === v.stageId);
          expect(stage?.workflowId).toBe(v.workflowId);
          expect(v.responsibleId === null || userIds.includes(v.responsibleId)).toBe(true);
          expect(new Set(v.tagIds).size).toBe(v.tagIds.length);
          for (const tagId of v.tagIds) expect(org.tagIds).toContain(tagId);
          expect(() => resolvePeriod('custom', v.firstVisitDate, v.firstVisitDate, v.firstVisitDate)).not.toThrow();
          expect(v.stageEnteredAt.getTime()).toBeLessThanOrEqual(now.getTime());
        }

        for (const m of data.movements) {
          const v = visitorById.get(m.visitorId);
          if (v === undefined) throw new Error(`movimentação ${m.id} sem visitante`);
          expect(authors).toContain(m.actorId);
          const from = m.fromStageId === null ? undefined : anyStage.find((s) => s.id === m.fromStageId);
          if (m.fromStageId !== null) expect(from?.workflowId).toBe(v.workflowId);
          if (m.toPosition !== null || m.toKind !== null) {
            const to = data.stages.find(
              (s) => s.workflowId === v.workflowId && s.position === m.toPosition && s.kind === m.toKind,
            );
            expect(to, `destino de ${m.id}`).toBeDefined();
            if (from !== undefined && to !== undefined) expect(m.movementStatus).toBe(movementStatus(from, to));
          }
          if (m.fromStageEnteredAt !== null) {
            expect(m.fromStageEnteredAt.getTime()).toBeLessThanOrEqual(m.createdAt.getTime());
          }
          expect(m.createdAt.getTime()).toBeLessThanOrEqual(v.stageEnteredAt.getTime());
          if (options.includeIncompleteMovements === false) {
            expect(data.stages.some((s) => s.id === m.fromStageId)).toBe(true);
            expect(m.fromStageEnteredAt).not.toBeNull();
            expect(m.toPosition).not.toBeNull();
          }
        }

        for (const c of data.contacts) {
          expect(visitorById.has(c.visitorId)).toBe(true);
          expect(authors).toContain(c.authorId);
          expect(c.createdAt.getTime()).toBeLessThanOrEqual(now.getTime());
        }

        if (options.avoidReassignedContacts === true) {
          for (const record of [
            ...data.contacts.map((c) => ({ visitorId: c.visitorId, by: c.authorId })),
            ...data.movements.map((m) => ({ visitorId: m.visitorId, by: m.actorId })),
          ]) {
            if (record.by !== null && org.acolhedorIds.includes(record.by)) {
              expect(visitorById.get(record.visitorId)?.responsibleId).toBe(record.by);
            }
          }
        }

        // Período: os presets são exatamente os de resolvePeriod.
        const { period } = filters;
        const resolved =
          period.preset === 'custom'
            ? resolvePeriod('custom', period.from, period.from, period.to)
            : resolvePeriod(period.preset, period.from);
        expect(resolved).toEqual(period);

        // O modelo de referência roda sobre qualquer cenário gerado.
        const report = referenceReport(data, filters, actor, now);
        expect(report.byResponsible === null).toBe(actor.role !== 'gestor');
      }),
      { numRuns: 200 },
    );
  });
});
