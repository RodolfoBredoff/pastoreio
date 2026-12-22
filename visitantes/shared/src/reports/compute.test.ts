import { describe, expect, it } from 'vitest';
import type { Actor } from '../policy';
import {
  computeReport,
  type ReportContact,
  type ReportData,
  type ReportFilters,
  type ReportMovement,
  type ReportStage,
  type ReportVisitor,
} from './compute';
import { resolvePeriod } from './periods';

/** Instante no relógio de São Paulo (-03:00 em 2026). */
const sp = (date: string, time = '12:00:00.000') => new Date(`${date}T${time}-03:00`);

const STAGES: ReportStage[] = [
  { id: 's2', workflowId: 'w1', name: 'Integrado', position: 2, kind: 'done', expectedDays: null },
  { id: 's0', workflowId: 'w1', name: 'Primeira visita', position: 0, kind: 'open', expectedDays: 3 },
  { id: 't0', workflowId: 'w2', name: 'Contato', position: 0, kind: 'open', expectedDays: 2 },
  { id: 's3', workflowId: 'w1', name: 'Desistiu', position: 3, kind: 'dropped', expectedDays: null },
  { id: 's1', workflowId: 'w1', name: 'Retorno', position: 1, kind: 'open', expectedDays: null },
  { id: 't1', workflowId: 'w2', name: 'Concluído', position: 1, kind: 'done', expectedDays: null },
];
const USERS = [
  { id: 'g', name: 'Gina' },
  { id: 'a2', name: 'Bruno' },
  { id: 'a1', name: 'Ana' },
];
const gestor: Actor = { userId: 'g', orgId: 'o', role: 'gestor' };
const ana: Actor = { userId: 'a1', orgId: 'o', role: 'acolhedor' };

const DEC = resolvePeriod('month', '2026-12-10');
const NOW = sp('2026-12-31');

function visitor(id: string, over: Partial<ReportVisitor> = {}): ReportVisitor {
  return {
    id,
    workflowId: 'w1',
    stageId: 's0',
    responsibleId: null,
    tagIds: [],
    firstVisitDate: '2026-12-10',
    stageEnteredAt: sp('2026-12-30'),
    ...over,
  };
}

function movement(id: string, visitorId: string, over: Partial<ReportMovement> = {}): ReportMovement {
  return {
    id,
    visitorId,
    fromStageId: 's0',
    toPosition: 1,
    toKind: 'open',
    movementStatus: 'avancou',
    fromStageEnteredAt: null,
    actorId: 'g',
    createdAt: sp('2026-12-15'),
    ...over,
  };
}

function contact(id: string, visitorId: string, over: Partial<ReportContact> = {}): ReportContact {
  return { id, visitorId, authorId: 'g', createdAt: sp('2026-12-15'), ...over };
}

function data(partial: Partial<ReportData> = {}): ReportData {
  return { visitors: [], stages: STAGES, movements: [], contacts: [], users: USERS, ...partial };
}

function run(d: ReportData, filters: Partial<ReportFilters> = {}, actor: Actor = gestor, now: Date = NOW) {
  return computeReport(d, { period: DEC, ...filters }, actor, now);
}

describe('computeReport: estado vazio (13.17)', () => {
  it('sem dados devolve empty, zeros, taxas vazias e todos os baldes', () => {
    const r = run(data());
    expect(r.empty).toBe(true);
    expect(r.participants).toBe(0);
    expect(r.newVisitors).toBe(0);
    expect(r.returnRate).toEqual({ count: 0, percent: null });
    expect(r.integrationRate.percent).toBeNull();
    expect(r.dropoutRate.percent).toBeNull();
    expect(r.contacts).toEqual({
      total: 0,
      medianDaysToFirstContact: null,
      firstContactWithin7Days: { count: 0, percent: null },
    });
    expect(r.newBySubperiod.map((b) => b.count)).toEqual([0, 0, 0, 0, 0]);
    expect(r.movementsByStatus).toEqual({ avancou: 0, retrocedeu: 0, concluiu: 0, encerrou: 0 });
    expect(r.averageDaysByStage).toEqual([]);
    expect(r.byResponsible?.map((row) => [row.userId, row.assigned])).toEqual([
      ['a1', 0],
      ['a2', 0],
      ['g', 0],
      [null, 0],
    ]);
  });

  it('fica vazio quando o filtro não pega nada, mas não quando há só contatos no Período', () => {
    const d = data({
      visitors: [visitor('v1', { responsibleId: 'a2' })],
      contacts: [contact('c1', 'v1', { authorId: 'a1' })],
    });
    expect(run(d, { tagIds: ['nenhuma'] }).empty).toBe(true);
    // Ana não é a Responsável de v1, mas fez um contato nele no Período.
    const r = run(d, {}, ana);
    expect(r.newVisitors).toBe(0);
    expect(r.contacts.total).toBe(1);
    expect(r.empty).toBe(false);
  });
});

describe('computeReport: escopo por perfil (13.2, 13.3)', () => {
  const d = data({
    visitors: [
      visitor('v1', { responsibleId: 'a1', firstVisitDate: '2026-12-10' }),
      visitor('v2', { responsibleId: 'a2', firstVisitDate: '2026-12-11' }),
      visitor('v3', { responsibleId: 'a1', firstVisitDate: '2026-11-15', stageId: 's1' }),
    ],
    contacts: [
      contact('c1', 'v2', { authorId: 'a1', createdAt: sp('2026-12-12') }), // v2 foi reatribuído depois
      contact('c2', 'v1', { authorId: 'a2', createdAt: sp('2026-12-12') }),
      contact('c3', 'v1', { authorId: 'a1', createdAt: sp('2026-12-13') }),
    ],
    movements: [movement('m1', 'v1', { actorId: 'g' }), movement('m2', 'v2', { actorId: 'a1' })],
  });

  it('o Gestor vê todos os visitantes, contatos e movimentações', () => {
    const r = run(d);
    expect(r.newVisitors).toBe(2);
    expect(r.participants).toBe(2);
    expect(r.contacts.total).toBe(3);
    expect(r.movementsTotal).toBe(2);
    expect(r.returnRate).toEqual({ count: 2, percent: 100 });
    expect(r.byResponsible?.reduce((sum, row) => sum + row.assigned, 0)).toBe(3);
  });

  it('o Acolhedor vê só os visitantes dele e só o que ele fez', () => {
    const r = run(d, {}, ana);
    expect(r.newVisitors).toBe(1); // v1
    expect(r.contacts.total).toBe(2); // c1 (em v2, de outro Responsável hoje) e c3
    expect(r.movementsTotal).toBe(1); // m2
    expect(r.participants).toBe(1); // só v1 é dele
    expect(r.returnRate).toEqual({ count: 0, percent: 0 }); // m1 foi feita pelo Gestor
    expect(r.contacts.medianDaysToFirstContact).toBe(3.5); // c3; c2 é de outra pessoa
    expect(r.byResponsible).toBeNull();
  });

  it('o Acolhedor não escapa do escopo com filtro de Responsável', () => {
    expect(run(d, { responsibleId: 'a2' }, ana)).toEqual(run(d, {}, ana));
  });

  it('o Gestor com filtro de Responsável vê o mesmo recorte daquela pessoa', () => {
    const asGestor = run(d, { responsibleId: 'a1' });
    const asAna = run(d, {}, ana);
    expect({ ...asGestor, byResponsible: null }).toEqual(asAna);
    expect(asGestor.byResponsible?.find((row) => row.userId === 'a1')).toMatchObject({
      assigned: 2,
      contacts: 2,
      movements: 1,
    });
  });
});

describe('computeReport: filtros de Workflow e Tags (13.6)', () => {
  const d = data({
    visitors: [
      visitor('v1', { tagIds: ['tA'] }),
      visitor('v2', { tagIds: ['tB'] }),
      visitor('v3'),
      visitor('v4', { workflowId: 'w2', stageId: 't0', tagIds: ['tA', 'tB'] }),
    ],
    contacts: [contact('c1', 'v1'), contact('c2', 'v2'), contact('c3', 'v3'), contact('c4', 'v4')],
  });

  it('aplica Workflow, Tags (qualquer uma) e os dois juntos a V e aos contatos', () => {
    const counts = (f: Partial<ReportFilters>) => {
      const r = run(d, f);
      return [r.newVisitors, r.contacts.total];
    };
    expect(counts({})).toEqual([4, 4]);
    expect(counts({ workflowId: 'w1' })).toEqual([3, 3]);
    expect(counts({ tagIds: ['tA'] })).toEqual([2, 2]);
    expect(counts({ tagIds: ['tA', 'tB'] })).toEqual([3, 3]);
    expect(counts({ workflowId: 'w1', tagIds: ['tA'] })).toEqual([1, 1]);
    expect(counts({ tagIds: [], workflowId: null })).toEqual([4, 4]);
  });

  it('ignora registros de visitantes que não estão nos dados', () => {
    const r = run(data({ contacts: [contact('c1', 'sumiu')], movements: [movement('m1', 'sumiu')] }));
    expect(r.contacts.total).toBe(0);
    expect(r.movementsTotal).toBe(0);
    expect(r.empty).toBe(true);
  });
});

describe('computeReport: Período em America/Sao_Paulo', () => {
  it('conta datas e instantes pelas bordas do dia em São Paulo, com as duas datas incluídas', () => {
    const r = run(
      data({
        visitors: [
          visitor('v1', { firstVisitDate: '2026-12-01' }),
          visitor('v2', { firstVisitDate: '2026-12-31' }),
          visitor('v3', { firstVisitDate: '2026-11-30' }),
          visitor('v4', { firstVisitDate: '2027-01-01' }),
          visitor('v5', { firstVisitDate: '2026-12-1' }), // malformada: nunca entra em C
        ],
        contacts: [
          contact('c1', 'v3', { createdAt: new Date('2026-12-01T03:00:00.000Z') }),
          contact('c2', 'v3', { createdAt: new Date('2026-12-01T02:59:59.999Z') }),
          contact('c3', 'v3', { createdAt: new Date('2027-01-01T02:59:59.999Z') }),
          contact('c4', 'v3', { createdAt: new Date('2027-01-01T03:00:00.000Z') }),
        ],
        movements: [
          movement('m1', 'v4', { createdAt: new Date('2026-12-01T02:59:59.999Z') }),
          movement('m2', 'v4', { createdAt: new Date('2027-01-01T02:59:59.999Z') }),
        ],
      }),
    );
    expect(r.newVisitors).toBe(2);
    expect(r.contacts.total).toBe(2);
    expect(r.movementsTotal).toBe(1);
    expect(r.participants).toBe(4); // v1, v2 (C), v3 (contatos), v4 (movimentação)
  });

  it('recusa Período inválido', () => {
    const inverted = { preset: 'custom', from: '2026-12-02', to: '2026-12-01' } as const;
    expect(() => computeReport(data(), { period: inverted }, gestor, NOW)).toThrow(RangeError);
  });
});

describe('computeReport: participantes e novos visitantes (13.7)', () => {
  it('conta visitantes de V com primeira visita, movimentação ou contato no Período', () => {
    const r = run(
      data({
        visitors: [
          visitor('novo'),
          visitor('movido', { firstVisitDate: '2026-10-01' }),
          visitor('contatado', { firstVisitDate: '2026-10-01' }),
          visitor('parado', { firstVisitDate: '2026-10-01' }),
          visitor('antigo', { firstVisitDate: '2026-10-01' }),
        ],
        movements: [movement('m1', 'movido'), movement('m2', 'antigo', { createdAt: sp('2026-11-30') })],
        contacts: [contact('c1', 'contatado'), contact('c2', 'novo'), contact('c3', 'antigo', { createdAt: sp('2027-01-01') })],
      }),
    );
    expect(r.participants).toBe(3);
    expect(r.newVisitors).toBe(1);
  });
});

describe('computeReport: visitantes por etapa (13.8)', () => {
  const d = data({
    visitors: [visitor('v1'), visitor('v2'), visitor('v3', { stageId: 's1' }), visitor('v4', { workflowId: 'w2', stageId: 't0' })],
  });

  it('com Workflow, lista as etapas dele em ordem de posição, inclusive com zero', () => {
    expect(run(d, { workflowId: 'w1' }).visitorsByStage).toEqual([
      { stageId: 's0', workflowId: 'w1', name: 'Primeira visita', position: 0, count: 2 },
      { stageId: 's1', workflowId: 'w1', name: 'Retorno', position: 1, count: 1 },
      { stageId: 's2', workflowId: 'w1', name: 'Integrado', position: 2, count: 0 },
      { stageId: 's3', workflowId: 'w1', name: 'Desistiu', position: 3, count: 0 },
    ]);
  });

  it('sem Workflow, lista as etapas de todos os workflows', () => {
    const r = run(d);
    expect(r.visitorsByStage.map((s) => [s.stageId, s.count])).toEqual([
      ['s0', 2],
      ['s1', 1],
      ['s2', 0],
      ['s3', 0],
      ['t0', 1],
      ['t1', 0],
    ]);
  });
});

describe('computeReport: movimentações por status (13.9)', () => {
  it('agrupa as movimentações do Período pelo status gravado', () => {
    const r = run(
      data({
        visitors: [visitor('v1')],
        movements: [
          movement('m1', 'v1', { movementStatus: 'avancou' }),
          movement('m2', 'v1', { movementStatus: 'avancou' }),
          movement('m3', 'v1', { movementStatus: 'retrocedeu' }),
          movement('m4', 'v1', { movementStatus: 'encerrou' }),
          movement('m5', 'v1', { movementStatus: 'concluiu', createdAt: sp('2026-11-30') }),
        ],
      }),
    );
    expect(r.movementsByStatus).toEqual({ avancou: 2, retrocedeu: 1, concluiu: 0, encerrou: 1 });
    expect(r.movementsTotal).toBe(4);
  });
});

describe('computeReport: novos por subperíodo (13.10)', () => {
  it('mês → semanas ISO cortadas no mês, com baldes zerados', () => {
    const r = run(
      data({
        visitors: ['2026-12-01', '2026-12-06', '2026-12-07', '2026-12-31', '2026-11-30'].map((date, i) =>
          visitor(`v${i}`, { firstVisitDate: date }),
        ),
      }),
    );
    expect(r.newBySubperiod).toEqual([
      { from: '2026-12-01', to: '2026-12-06', count: 2 },
      { from: '2026-12-07', to: '2026-12-13', count: 1 },
      { from: '2026-12-14', to: '2026-12-20', count: 0 },
      { from: '2026-12-21', to: '2026-12-27', count: 0 },
      { from: '2026-12-28', to: '2026-12-31', count: 1 },
    ]);
  });

  it('semana → dias; ano → meses', () => {
    const visitors = ['2026-02-28', '2026-12-21', '2026-12-21', '2026-12-27'].map((date, i) =>
      visitor(`v${i}`, { firstVisitDate: date }),
    );
    const week = run(data({ visitors }), { period: resolvePeriod('week', '2026-12-23') });
    expect(week.newBySubperiod.map((b) => b.count)).toEqual([2, 0, 0, 0, 0, 0, 1]);
    const year = run(data({ visitors }), { period: resolvePeriod('year', '2026-06-01') });
    expect(year.newBySubperiod.map((b) => b.count)).toEqual([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3]);
    expect(year.newVisitors).toBe(4);
  });
});

describe('computeReport: taxas da coorte (13.11, 13.12)', () => {
  it('retorno: etapa atual de posição ≥ 1 ou movimentação do Período para posição ≥ 1', () => {
    const r = run(
      data({
        visitors: [
          visitor('r1', { stageId: 's1' }),
          visitor('r2'),
          visitor('r3'),
          visitor('r4'),
          visitor('r5', { stageId: 's2' }),
          visitor('fora', { stageId: 's1', firstVisitDate: '2026-11-01' }),
        ],
        movements: [
          movement('m1', 'r2', { toPosition: 1 }),
          movement('m2', 'r3', { toPosition: 2, createdAt: sp('2026-11-30') }),
          movement('m3', 'r4', { toPosition: 0, movementStatus: 'retrocedeu' }),
        ],
      }),
    );
    expect(r.newVisitors).toBe(5);
    expect(r.returnRate).toEqual({ count: 3, percent: 60 });
  });

  it('integração e desistência: etapa atual ou movimentação do Período; o mesmo visitante pode contar nas duas', () => {
    const r = run(
      data({
        visitors: [
          visitor('i1', { stageId: 's2' }),
          visitor('i2'),
          visitor('i3', { stageId: 's3' }),
          visitor('i4'),
          visitor('i5', { stageId: 's1' }),
        ],
        movements: [
          movement('m1', 'i2', { toPosition: 2, toKind: 'done', movementStatus: 'concluiu' }),
          movement('m2', 'i4', { toPosition: 2, toKind: 'done', movementStatus: 'concluiu' }),
          movement('m3', 'i4', { toPosition: 3, toKind: 'dropped', movementStatus: 'encerrou' }),
        ],
      }),
    );
    expect(r.integrationRate).toEqual({ count: 3, percent: 60 });
    expect(r.dropoutRate).toEqual({ count: 2, percent: 40 });
  });

  it('taxas ficam vazias quando a coorte é vazia', () => {
    const r = run(data({ visitors: [visitor('v1', { stageId: 's2', firstVisitDate: '2026-11-01' })] }));
    expect(r.newVisitors).toBe(0);
    expect(r.returnRate).toEqual({ count: 0, percent: null });
    expect(r.integrationRate).toEqual({ count: 0, percent: null });
    expect(r.contacts.firstContactWithin7Days).toEqual({ count: 0, percent: null });
  });
});

describe('computeReport: eficiência dos contatos (13.13)', () => {
  const base = [visitor('v1'), visitor('v2'), visitor('v3'), visitor('v4')];
  const contacts = [
    contact('c1', 'v1', { createdAt: sp('2026-12-10', '12:00:00') }), // 0,5 dia
    contact('c2', 'v2', { createdAt: sp('2026-12-12', '00:00:00') }),
    contact('c3', 'v2', { createdAt: sp('2026-12-11', '06:00:00') }), // primeiro de v2: 1,25 dia
    contact('c4', 'v3', { createdAt: sp('2026-12-20', '00:00:00') }), // 10 dias
  ];

  it('conta contatos e calcula a mediana até o primeiro contato, arredondada depois', () => {
    const r = run(data({ visitors: base, contacts }));
    expect(r.contacts.total).toBe(4);
    expect(r.contacts.medianDaysToFirstContact).toBe(1.3); // mediana 1,25
    expect(r.contacts.firstContactWithin7Days).toEqual({ count: 2, percent: 50 }); // v4 sem contato
  });

  it('com quantidade par, a mediana é a média dos dois do meio', () => {
    const extra = contact('c5', 'v4', { createdAt: sp('2026-12-14', '00:00:00') }); // 4 dias
    const r = run(data({ visitors: base, contacts: [...contacts, extra] }));
    expect(r.contacts.medianDaysToFirstContact).toBe(2.6); // (1,25 + 4) / 2 = 2,625
  });

  it('atraso tem mínimo zero e o limite de 7 dias inclui exatamente 7 × 24 h', () => {
    const r = run(
      data({
        visitors: [visitor('antes', { firstVisitDate: '2026-12-20' }), visitor('limite'), visitor('passou')],
        contacts: [
          contact('c1', 'antes', { createdAt: sp('2026-12-15') }),
          contact('c2', 'limite', { createdAt: sp('2026-12-17', '00:00:00.000') }),
          contact('c3', 'passou', { createdAt: sp('2026-12-17', '00:00:00.001') }),
        ],
      }),
    );
    expect(r.contacts.medianDaysToFirstContact).toBe(7);
    expect(r.contacts.firstContactWithin7Days).toEqual({ count: 2, percent: (2 * 100) / 3 });
    const onlyEarly = run(
      data({
        visitors: [visitor('antes', { firstVisitDate: '2026-12-20' })],
        contacts: [contact('c1', 'antes', { createdAt: sp('2026-12-15') })],
      }),
    );
    expect(onlyEarly.contacts.medianDaysToFirstContact).toBe(0);
  });
});

describe('computeReport: tempo médio por etapa (13.14)', () => {
  it('média em dias por etapa de origem, sem negativos e sem movimentações sem data de entrada', () => {
    const stay = (id: string, visitorId: string, fromStageId: string, entered: Date, left: Date) =>
      movement(id, visitorId, { fromStageId, fromStageEnteredAt: entered, createdAt: left });
    const r = run(
      data({
        visitors: [visitor('v1'), visitor('v2'), visitor('v3')],
        movements: [
          stay('m1', 'v1', 's0', sp('2026-12-01', '00:00:00'), sp('2026-12-03', '00:00:00')), // 2 dias
          stay('m2', 'v2', 's0', sp('2026-12-01', '00:00:00'), sp('2026-12-04', '12:00:00')), // 3,5 dias
          stay('m3', 'v1', 's1', sp('2026-12-05', '12:00:00'), sp('2026-12-05', '00:00:00')), // negativo → 0
          movement('m4', 'v2', { fromStageId: 's1', fromStageEnteredAt: null }),
          stay('m5', 'v3', 'excluida', sp('2026-12-01'), sp('2026-12-02')),
          stay('m6', 'v3', 's0', sp('2026-11-01'), sp('2026-11-30')), // fora do Período
        ],
      }),
    );
    expect(r.averageDaysByStage).toEqual([
      { stageId: 's0', name: 'Primeira visita', movements: 2, averageDays: 2.75 },
      { stageId: 's1', name: 'Retorno', movements: 1, averageDays: 0 },
      { stageId: 'excluida', name: null, movements: 1, averageDays: 1 },
    ]);
    expect(r.movementsTotal).toBe(5);
  });
});

describe('computeReport: atrasados agora (13.15)', () => {
  const d = data({
    visitors: [
      visitor('v1', { responsibleId: 'a1', stageId: 's0', stageEnteredAt: sp('2026-12-27') }), // 4 dias > 3
      visitor('v2', { stageId: 's0', stageEnteredAt: sp('2026-12-28') }), // 3 dias, no prazo
      visitor('v3', { stageId: 's2', stageEnteredAt: sp('2026-01-01') }), // concluído
      visitor('v4', { stageId: 's1', stageEnteredAt: sp('2026-01-01') }), // sem prazo
      visitor('v5', { workflowId: 'w2', stageId: 't0', stageEnteredAt: sp('2026-12-20'), firstVisitDate: '2025-01-01' }),
    ],
  });

  it('usa isOverdue com o instante atual, sobre V', () => {
    expect(run(d).overdue).toBe(2);
    expect(run(d, { workflowId: 'w1' }).overdue).toBe(1);
    expect(run(d, {}, ana).overdue).toBe(1);
    expect(run(d, {}, gestor, sp('2026-12-30')).overdue).toBe(1); // v1 ainda no prazo
  });
});

describe('computeReport: tabela por Responsável (13.16)', () => {
  it('uma linha por usuário, ids sem usuário e "Sem responsável" no fim; colunas somam os totais', () => {
    const r = run(
      data({
        visitors: [
          visitor('v1', { responsibleId: 'a1', stageEnteredAt: sp('2026-12-20') }),
          visitor('v2', { responsibleId: 'a1' }),
          visitor('v3', { responsibleId: 'a2' }),
          visitor('v4'),
          visitor('v5', { responsibleId: 'removido' }),
        ],
        contacts: [
          contact('c1', 'v1', { authorId: 'a1' }),
          contact('c2', 'v3', { authorId: 'g' }),
          contact('c3', 'v2', { authorId: 'removido' }),
          contact('c4', 'v4', { authorId: null }),
        ],
        movements: [movement('m1', 'v1', { actorId: 'a2' }), movement('m2', 'v3', { actorId: 'a1' })],
      }),
    );
    expect(r.byResponsible).toEqual([
      { userId: 'a1', name: 'Ana', assigned: 2, contacts: 1, movements: 1, overdue: 1 },
      { userId: 'a2', name: 'Bruno', assigned: 1, contacts: 0, movements: 1, overdue: 0 },
      { userId: 'g', name: 'Gina', assigned: 0, contacts: 1, movements: 0, overdue: 0 },
      { userId: 'removido', name: null, assigned: 1, contacts: 1, movements: 0, overdue: 0 },
      { userId: null, name: null, assigned: 1, contacts: 1, movements: 0, overdue: 0 },
    ]);
    expect(r.overdue).toBe(1);
    expect(r.contacts.total).toBe(4);
    expect(r.movementsTotal).toBe(2);
  });
});

describe('computeReport: determinismo (13.18)', () => {
  it('a ordem das listas de entrada não muda o resultado', () => {
    const d = data({
      visitors: [
        visitor('v1', { responsibleId: 'a1', tagIds: ['tA', 'tB'] }),
        visitor('v2', { responsibleId: 'a2', stageId: 's1', firstVisitDate: '2026-12-02' }),
        visitor('v3', { stageId: 's2', firstVisitDate: '2026-12-28' }),
      ],
      contacts: [
        contact('c1', 'v1', { createdAt: sp('2026-12-11') }),
        contact('c2', 'v1', { createdAt: sp('2026-12-12') }),
        contact('c3', 'v2', { authorId: 'a2', createdAt: sp('2026-12-20') }),
      ],
      movements: [
        movement('m1', 'v2', { fromStageEnteredAt: sp('2026-12-02'), createdAt: sp('2026-12-05') }),
        movement('m2', 'v3', {
          fromStageId: 's1',
          toPosition: 2,
          toKind: 'done',
          movementStatus: 'concluiu',
          fromStageEnteredAt: sp('2026-12-28'),
          createdAt: sp('2026-12-29'),
        }),
        movement('m3', 'v3', { fromStageEnteredAt: sp('2026-12-28', '06:00:00'), createdAt: sp('2026-12-28', '18:00:00') }),
      ],
    });
    const reversed: ReportData = {
      visitors: [...d.visitors].reverse().map((v) => ({ ...v, tagIds: [...v.tagIds].reverse() })),
      stages: [...d.stages].reverse(),
      movements: [...d.movements].reverse(),
      contacts: [...d.contacts].reverse(),
      users: [...d.users].reverse(),
    };
    const first = run(d);
    expect(run(d)).toEqual(first);
    expect(run(reversed)).toEqual(first);
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);
  });
});
