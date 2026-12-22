// Modelo de referência dos relatórios, só para testes (tarefa 14.2; usado nas Properties 22
// e 25). O nome `*.testutil.ts` deixa o arquivo fora do `vitest run`, mas dentro do typecheck.
//
// Reescreve `computeReport` a partir da seção "Relatórios (`computeReport`)" do design e das
// leituras 1–10 do cabeçalho de compute.ts, que valem como especificação. De compute.ts e
// periods.ts vêm só os tipos; nada vem de overdue.ts nem de dates.ts. O código é ingênuo de
// propósito: para cada pergunta ele filtra e conta as listas de novo, sem índices, sem
// ordenação prévia e sem cache.
//
// O fuso entra por um caminho diferente do de periods.ts, para que um erro lá apareça aqui:
// - "Instante no Período": a data do instante em São Paulo, lida com `Intl`, fica entre `from`
//   e `to` (comparação dos textos 'AAAA-MM-DD'). Não há bordas `[start, end)`.
// - "00:00 de first_visit_date": o primeiro milissegundo cuja data em São Paulo é aquela, achado
//   por busca binária sobre o instante. Não há cálculo de deslocamento do fuso. Nos dias em que
//   o horário de verão começava à meia-noite, esse instante é 01:00 local.
// - Baldes por subperíodo: laço dia a dia em UTC, abrindo um balde no primeiro dia do Período e
//   depois em todo dia (semana), em toda segunda-feira (mês) ou em todo dia 1º (ano e
//   personalizado).
//
// Onde as leituras fixam a conta, a aritmética é a mesma de compute.ts, para que os números
// saiam idênticos e não só próximos: durações em ms inteiros divididas no fim
// (`soma / quantidade / DIA`), taxas como `count * 100 / |C|`, mediana sobre os atrasos em ms e
// `Math.round(dias * 10) / 10` no fim.
//
// Pontos que as leituras deixam implícitos, resolvidos como em compute.ts:
// - As linhas de ids fora de `data.users` (usuários removidos) saem dos registros do escopo
//   (V, contatos e movimentações do relatório), não de todos os dados.
// - Ordem das listas: etapas por workflow, posição e id, comparando textos por unidade de código
//   (não por idioma); tempo por etapa com as etapas conhecidas nessa ordem e depois as que não
//   estão em `data.stages`, por id; tabela por Responsável com os usuários por nome (pt-BR) e
//   id, depois os ids sem usuário, por id, e "Sem responsável" no fim.
import type { Actor } from '../policy';
import type { MovementStatus, StageKind } from '../types';
import type {
  Report,
  ReportContact,
  ReportData,
  ReportFilters,
  ReportMovement,
  ReportRate,
  ReportResponsibleRow,
  ReportStage,
  ReportStageCount,
  ReportStageDuration,
  ReportSubperiodCount,
  ReportVisitor,
} from './compute';
import type { Period, Subperiod } from './periods';

const DAY_MS = 24 * 60 * 60 * 1000;
const STATUSES: readonly MovementStatus[] = ['avancou', 'retrocedeu', 'concluiu', 'encerrou'];
const PRESETS: readonly string[] = ['week', 'month', 'year', 'custom'];

const saoPauloCalendar = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Data 'AAAA-MM-DD' do instante `ms` (epoch) no calendário de America/Sao_Paulo. */
export function saoPauloDateOf(ms: number): string {
  let year = '';
  let month = '';
  let day = '';
  for (const part of saoPauloCalendar.formatToParts(ms)) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year.padStart(4, '0')}-${month}-${day}`;
}

/** `true` se `value` é uma data 'AAAA-MM-DD' que existe no calendário. */
function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(value);
}

/**
 * Primeiro instante (epoch ms) da data 'AAAA-MM-DD' em São Paulo: o menor milissegundo cuja
 * data em São Paulo é `date`. Busca binária entre 12:00 UTC da véspera, que em São Paulo
 * (2 a 3 h atrás de UTC desde 1914) ainda é a véspera, e 12:00 UTC do dia, que já é o dia.
 * Lança `RangeError` se a data não existir.
 */
export function saoPauloDayStart(date: string): number {
  if (!isRealDate(date)) throw new RangeError('Data inválida');
  let before = Date.parse(`${date}T12:00:00Z`) - DAY_MS; // data em São Paulo < `date`
  let after = before + DAY_MS; // data em São Paulo = `date`
  while (after - before > 1) {
    const mid = Math.floor((before + after) / 2);
    if (saoPauloDateOf(mid) < date) before = mid;
    else after = mid;
  }
  return after;
}

/** Baldes do gráfico de novos visitantes (13.10), montados dia a dia. */
export function referenceSubperiods(period: Period): Subperiod[] {
  const buckets: Subperiod[] = [];
  const day = new Date(`${period.from}T00:00:00Z`);
  for (let date = period.from; date <= period.to; ) {
    const last = buckets[buckets.length - 1];
    const opensBucket =
      last === undefined ||
      period.preset === 'week' ||
      (period.preset === 'month' && day.getUTCDay() === 1) ||
      ((period.preset === 'year' || period.preset === 'custom') && day.getUTCDate() === 1);
    if (opensBucket || last === undefined) buckets.push({ from: date, to: date });
    else last.to = date;
    day.setUTCDate(day.getUTCDate() + 1);
    date = day.toISOString().slice(0, 10);
  }
  return buckets;
}

function checkPeriod(period: Period): void {
  const valid =
    PRESETS.includes(period.preset) &&
    isRealDate(period.from) &&
    isRealDate(period.to) &&
    period.from <= period.to;
  if (!valid) throw new RangeError('Período inválido');
}

/** Comparação de textos por unidade de código, a mesma de `<` e `>`. */
function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Etapas em ordem de workflow, posição e id. */
function inStageOrder(stages: readonly ReportStage[]): ReportStage[] {
  return [...stages].sort(
    (a, b) => compareText(a.workflowId, b.workflowId) || a.position - b.position || compareText(a.id, b.id),
  );
}

function rateOf(count: number, cohortSize: number): ReportRate {
  return { count, percent: cohortSize === 0 ? null : (count * 100) / cohortSize };
}

/** Atrasado (13.15): etapa em andamento, com prazo, e mais dias completos (24 h) na etapa que o prazo. */
function overdueNow(stage: ReportStage, enteredAt: Date, now: Date): boolean {
  if (stage.kind !== 'open' || stage.expectedDays === null) return false;
  const elapsed = now.getTime() - enteredAt.getTime();
  const fullDays = elapsed > 0 ? Math.floor(elapsed / DAY_MS) : 0; // NaN > 0 é falso
  return fullDays > stage.expectedDays;
}

/**
 * Relatório calculado do jeito mais direto possível a partir das definições do design.
 * Mesma assinatura e mesmo resultado esperado de `computeReport`.
 */
export function referenceReport(data: ReportData, filters: ReportFilters, actor: Actor, now: Date): Report {
  const period = filters.period;
  checkPeriod(period);
  const instantInPeriod = (at: Date): boolean => {
    const ms = at.getTime();
    if (Number.isNaN(ms)) return false;
    const date = saoPauloDateOf(ms);
    return period.from <= date && date <= period.to;
  };
  const dateInPeriod = (date: string): boolean => isRealDate(date) && period.from <= date && date <= period.to;

  const findVisitor = (id: string) => data.visitors.find((v) => v.id === id);
  const findStage = (id: string) => data.stages.find((s) => s.id === id);

  // Filtros de Workflow e Tags (qualquer uma das escolhidas).
  const chosenWorkflow = filters.workflowId ?? null;
  const chosenTags = filters.tagIds ?? [];
  const passesWorkflowAndTags = (v: ReportVisitor): boolean =>
    (chosenWorkflow === null || v.workflowId === chosenWorkflow) &&
    (chosenTags.length === 0 || chosenTags.some((tagId) => v.tagIds.includes(tagId)));

  // Pessoa do escopo: o Acolhedor (ou qualquer perfil que não seja Gestor) é sempre ele mesmo;
  // o Gestor, a pessoa do filtro de Responsável, se houver.
  const person = actor.role === 'gestor' ? (filters.responsibleId ?? null) : actor.userId;
  const isPerson = (userId: string | null): boolean => person === null || userId === person;

  // V, contatos (K), movimentações (M) e coorte (C).
  const V = data.visitors.filter((v) => passesWorkflowAndTags(v) && isPerson(v.responsibleId));
  const recordInScope = (visitorId: string, at: Date, by: string | null): boolean => {
    const visitor = findVisitor(visitorId);
    return visitor !== undefined && passesWorkflowAndTags(visitor) && instantInPeriod(at) && isPerson(by);
  };
  const K = data.contacts.filter((c) => recordInScope(c.visitorId, c.createdAt, c.authorId));
  const M = data.movements.filter((m) => recordInScope(m.visitorId, m.createdAt, m.actorId));
  const C = V.filter((v) => dateInPeriod(v.firstVisitDate));

  const movementsOf = (visitorId: string) => M.filter((m) => m.visitorId === visitorId);
  const contactsOf = (visitorId: string) => K.filter((c) => c.visitorId === visitorId);

  // Participantes (13.7).
  const participants = V.filter(
    (v) => C.includes(v) || movementsOf(v.id).length > 0 || contactsOf(v.id).length > 0,
  ).length;

  // Visitantes por etapa (13.8).
  const listedStages = data.stages.filter((s) => chosenWorkflow === null || s.workflowId === chosenWorkflow);
  const visitorsByStage: ReportStageCount[] = inStageOrder(listedStages).map((s) => ({
    stageId: s.id,
    workflowId: s.workflowId,
    name: s.name,
    position: s.position,
    count: V.filter((v) => v.stageId === s.id).length,
  }));

  // Movimentações por status (13.9).
  const movementsByStatus: Record<MovementStatus, number> = { avancou: 0, retrocedeu: 0, concluiu: 0, encerrou: 0 };
  for (const status of STATUSES) movementsByStatus[status] = M.filter((m) => m.movementStatus === status).length;

  // Novos por subperíodo (13.10).
  const newBySubperiod: ReportSubperiodCount[] = referenceSubperiods(period).map((b) => ({
    from: b.from,
    to: b.to,
    count: C.filter((v) => b.from <= v.firstVisitDate && v.firstVisitDate <= b.to).length,
  }));

  // Taxas (13.11, 13.12): etapa atual ou alguma movimentação do escopo para a etapa pedida.
  const reached = (v: ReportVisitor, test: (position: number | null, kind: StageKind | null) => boolean): boolean => {
    const current = findStage(v.stageId);
    if (current !== undefined && test(current.position, current.kind)) return true;
    return movementsOf(v.id).some((m) => test(m.toPosition, m.toKind));
  };
  const returned = C.filter((v) => reached(v, (position) => position !== null && position >= 1)).length;
  const integrated = C.filter((v) => reached(v, (_position, kind) => kind === 'done')).length;
  const droppedOut = C.filter((v) => reached(v, (_position, kind) => kind === 'dropped')).length;

  // Eficiência dos contatos (13.13): atraso entre 00:00 da primeira visita e o primeiro contato.
  const delays: number[] = [];
  for (const v of C) {
    const own = contactsOf(v.id);
    if (own.length === 0) continue;
    const first = Math.min(...own.map((c) => c.createdAt.getTime()));
    delays.push(Math.max(0, first - saoPauloDayStart(v.firstVisitDate)));
  }
  delays.sort((a, b) => a - b);
  let medianDays: number | null = null;
  if (delays.length > 0) {
    const half = delays.length / 2;
    const medianMs = Number.isInteger(half)
      ? ((delays[half - 1] ?? 0) + (delays[half] ?? 0)) / 2
      : (delays[Math.floor(half)] ?? 0);
    medianDays = Math.round((medianMs / DAY_MS) * 10) / 10;
  }
  const within7Days = delays.filter((ms) => ms <= 7 * DAY_MS).length;

  // Tempo médio por etapa de origem (13.14).
  const stays: { stageId: string; ms: number }[] = [];
  for (const m of M) {
    if (m.fromStageId === null || m.fromStageEnteredAt === null) continue;
    const ms = m.createdAt.getTime() - m.fromStageEnteredAt.getTime();
    if (Number.isNaN(ms)) continue;
    stays.push({ stageId: m.fromStageId, ms: Math.max(0, ms) });
  }
  const originIds = [...new Set(stays.map((s) => s.stageId))];
  const knownOrigins = inStageOrder(data.stages.filter((s) => originIds.includes(s.id))).map((s) => s.id);
  const unknownOrigins = originIds.filter((id) => findStage(id) === undefined).sort(compareText);
  const averageDaysByStage: ReportStageDuration[] = [...knownOrigins, ...unknownOrigins].map((stageId) => {
    const own = stays.filter((s) => s.stageId === stageId);
    const totalMs = own.reduce((sum, s) => sum + s.ms, 0);
    return { stageId, name: findStage(stageId)?.name ?? null, movements: own.length, averageDays: totalMs / own.length / DAY_MS };
  });

  // Atrasados agora (13.15).
  const isOverdueVisitor = (v: ReportVisitor): boolean => {
    const stage = findStage(v.stageId);
    return stage !== undefined && overdueNow(stage, v.stageEnteredAt, now);
  };
  const overdue = V.filter(isOverdueVisitor).length;

  return {
    period: { preset: period.preset, from: period.from, to: period.to },
    empty: V.length === 0 && K.length === 0 && M.length === 0,
    participants,
    newVisitors: C.length,
    visitorsByStage,
    movementsByStatus,
    movementsTotal: M.length,
    newBySubperiod,
    returnRate: rateOf(returned, C.length),
    integrationRate: rateOf(integrated, C.length),
    dropoutRate: rateOf(droppedOut, C.length),
    contacts: {
      total: K.length,
      medianDaysToFirstContact: medianDays,
      firstContactWithin7Days: rateOf(within7Days, C.length),
    },
    averageDaysByStage,
    overdue,
    byResponsible: actor.role === 'gestor' ? responsibleTable(data, V, K, M, isOverdueVisitor) : null,
  };
}

/** Tabela por Responsável (13.16), só para o Gestor. */
function responsibleTable(
  data: ReportData,
  V: readonly ReportVisitor[],
  K: readonly ReportContact[],
  M: readonly ReportMovement[],
  isOverdueVisitor: (v: ReportVisitor) => boolean,
): ReportResponsibleRow[] {
  const row = (userId: string | null, name: string | null): ReportResponsibleRow => ({
    userId,
    name,
    assigned: V.filter((v) => v.responsibleId === userId).length,
    contacts: K.filter((c) => c.authorId === userId).length,
    movements: M.filter((m) => m.actorId === userId).length,
    overdue: V.filter((v) => v.responsibleId === userId && isOverdueVisitor(v)).length,
  });
  const users = [...data.users].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || compareText(a.id, b.id));
  const mentioned = [...V.map((v) => v.responsibleId), ...K.map((c) => c.authorId), ...M.map((m) => m.actorId)];
  const unknownIds = [...new Set(mentioned)]
    .filter((id): id is string => id !== null && !data.users.some((u) => u.id === id))
    .sort(compareText);
  return [...users.map((u) => row(u.id, u.name)), ...unknownIds.map((id) => row(id, null)), row(null, null)];
}
