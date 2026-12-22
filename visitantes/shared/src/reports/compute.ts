// Relatórios (design: "Relatórios (`computeReport`)", Req. 13.2–13.18).
//
// Função pura e determinística: não lê o relógio (`now` é parâmetro) e ordena as entradas
// por id antes de calcular, então a ordem das listas não muda o resultado (13.18). As somas
// de durações são feitas em ms inteiros, que são exatos, e só divididas no fim.
//
// Leituras adotadas onde o design deixa margem (sempre a mais literal):
// 1. Contatos (K) e movimentações (M) são sempre os do "Escopo" do design: sobre visitantes
//    que passam nos filtros de Workflow e Tags, com data no Período e, para o Acolhedor ou
//    para o Gestor com filtro de Responsável, feitos por essa pessoa. Todo indicador que fala
//    em "movimentação", "nota" ou "contato" usa K e M: participantes, taxas ("alguma
//    movimentação"), primeiro contato e tempo por etapa. Movimentações e contatos fora do
//    Período ou feitos por outra pessoa não contam (a Property 22 exige isso do Acolhedor).
// 2. Contatos e movimentações de visitantes ausentes de `data.visitors` são ignorados, porque
//    não dá para saber se passam nos filtros (a API já tira os de `visible = false`).
// 3. "Nota" em participantes é o Registro_de_Contato: `ReportData` só traz notas de contato.
// 4. Taxas: `count * 100 / |C|`, sem arredondar; `percent` é `null` quando |C| = 0.
// 5. Mediana até o primeiro contato: atraso de cada visitante de C com contato em K, com
//    mínimo zero; mediana dos valores exatos (média dos dois do meio quando a quantidade é
//    par) e só depois o arredondamento para 1 casa com `Math.round(dias * 10) / 10`.
//    Fica `null` quando nenhum visitante de C teve contato.
// 6. "Em até 7 dias": atraso ≤ 7 × 24 h contado de 00:00 de `first_visit_date`, a mesma
//    medida da mediana. O denominador é |C|.
// 7. Tempo médio por etapa: sem arredondar; cada duração tem mínimo zero; movimentações sem
//    `fromStageId` ou `fromStageEnteredAt` ficam fora da média, mas contam por status.
// 8. Visitantes por etapa sem Workflow escolhido: lista as etapas de todos os workflows de
//    `data.stages` (o portal pede para escolher um). Assim, filtrar por Workflow dá o mesmo
//    que restringir os dados ao Workflow (Property 23).
// 9. Tabela por Responsável: uma linha por usuário de `data.users` (mesmo com zeros, também
//    quando há filtro de Responsável), uma linha com `name: null` para cada id que aparece
//    como Responsável, autor ou ator e não está em `data.users` (usuário removido) e a linha
//    "Sem responsável" (`userId: null`), que também recebe contatos e movimentações sem
//    autor. Assim cada coluna soma o total correspondente do relatório.
// 10. Para o Acolhedor, `filters.responsibleId` é ignorado: o escopo é sempre ele mesmo.
//     Qualquer perfil que não seja Gestor é tratado como Acolhedor (falha fechada).
import { isOverdue } from '../overdue';
import type { Actor } from '../policy';
import type { MovementStatus, StageKind } from '../types';
import {
  isCalendarDate,
  periodBounds,
  startOfDayInSaoPaulo,
  subperiods,
  type Period,
  type Subperiod,
} from './periods';

const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_CONTACT_MAX_DAYS = 7;

export const MOVEMENT_STATUSES: readonly MovementStatus[] = ['avancou', 'retrocedeu', 'concluiu', 'encerrou'];

/** Etapa de um workflow (tabela `stages`). `position` começa em 0 (primeira etapa). */
export type ReportStage = {
  id: string;
  workflowId: string;
  name: string;
  position: number;
  kind: StageKind;
  expectedDays: number | null;
};

/** Visitante da Organização com `visible = true` (tabela `visitors` e `visitor_tags`). */
export type ReportVisitor = {
  id: string;
  workflowId: string;
  /** Etapa atual. */
  stageId: string;
  responsibleId: string | null;
  tagIds: readonly string[];
  /** `first_visit_date`, 'AAAA-MM-DD' em America/Sao_Paulo. É a "data de registro" (13.7). */
  firstVisitDate: string;
  stageEnteredAt: Date;
};

/** Movimentação: evento `moved` de `visitor_events`, com os nomes de `VisitorEvent`. */
export type ReportMovement = {
  id: string;
  visitorId: string;
  /** Etapa de origem; agrupa o tempo médio por etapa (13.14). */
  fromStageId: string | null;
  toPosition: number | null;
  toKind: StageKind | null;
  /** Status gravado no momento da movimentação (13.9). */
  movementStatus: MovementStatus;
  /** Quando o visitante entrou na etapa de origem. */
  fromStageEnteredAt: Date | null;
  actorId: string | null;
  createdAt: Date;
};

/** Registro_de_Contato: nota com `is_contact = true`, com os nomes de `Note`. */
export type ReportContact = {
  id: string;
  visitorId: string;
  authorId: string | null;
  createdAt: Date;
};

/** Usuário que ganha linha na tabela por Responsável. */
export type ReportUser = { id: string; name: string };

/**
 * Dados de uma Organização, já restritos a ela e a `visible = true` pela API.
 * `movements` traz só eventos `moved`; `contacts`, só notas com `is_contact = true`.
 * Os ids são únicos em cada lista (chave primária).
 */
export type ReportData = {
  visitors: readonly ReportVisitor[];
  stages: readonly ReportStage[];
  movements: readonly ReportMovement[];
  contacts: readonly ReportContact[];
  users: readonly ReportUser[];
};

/** Filtros do relatório (13.4, 13.5). Campo ausente, `null` ou lista vazia não filtra. */
export type ReportFilters = {
  /** Resultado de `resolvePeriod`. */
  period: Period;
  /** Um workflow, ou todos. */
  workflowId?: string | null;
  /** O visitante precisa ter pelo menos uma destas tags. */
  tagIds?: readonly string[] | null;
  /** Só vale para o Gestor (13.5). Para o Acolhedor é ignorado. */
  responsibleId?: string | null;
};

/** Contagem e porcentagem (0–100) sobre a coorte C; `percent` é `null` se |C| = 0. */
export type ReportRate = { count: number; percent: number | null };

export type ReportStageCount = { stageId: string; workflowId: string; name: string; position: number; count: number };

export type ReportSubperiodCount = Subperiod & { count: number };

export type ReportStageDuration = {
  /** Etapa de origem das movimentações. */
  stageId: string;
  /** `null` se a etapa não está em `data.stages` (por exemplo, foi excluída). */
  name: string | null;
  /** Movimentações usadas na média. */
  movements: number;
  averageDays: number;
};

export type ReportResponsibleRow = {
  /** `null` é a linha "Sem responsável". */
  userId: string | null;
  /** `null` na linha "Sem responsável" e para ids que não estão em `data.users`. */
  name: string | null;
  /** Visitantes de V com este Responsável. */
  assigned: number;
  /** Contatos do Período feitos por este usuário. */
  contacts: number;
  /** Movimentações do Período feitas por este usuário. */
  movements: number;
  /** Visitantes de V com este Responsável atrasados agora. */
  overdue: number;
};

/** Resultado do relatório. Só tem strings, números, booleanos, `null` e listas: vai direto para JSON. */
export type Report = {
  period: Period;
  /** V vazio e nenhum contato nem movimentação no Período (13.17). */
  empty: boolean;
  /** Visitantes de V com primeira visita, movimentação ou contato no Período (13.7). */
  participants: number;
  /** |C|: visitantes de V com primeira visita no Período (13.7). */
  newVisitors: number;
  /** V por etapa atual (13.8), em ordem de workflow, posição e id, incluindo etapas com zero. */
  visitorsByStage: ReportStageCount[];
  /** Movimentações do Período por status (13.9). */
  movementsByStatus: Record<MovementStatus, number>;
  movementsTotal: number;
  /** Novos visitantes por subperíodo, incluindo os baldes com zero (13.10). */
  newBySubperiod: ReportSubperiodCount[];
  /** C que chegou a etapa de posição ≥ 1 (13.11). */
  returnRate: ReportRate;
  /** C que chegou a etapa do tipo concluído (13.12). */
  integrationRate: ReportRate;
  /** C que chegou a etapa do tipo encerrado (13.12). */
  dropoutRate: ReportRate;
  /** Eficiência dos contatos (13.13). */
  contacts: {
    total: number;
    /** Em dias, com 1 casa; `null` se nenhum visitante de C teve contato. */
    medianDaysToFirstContact: number | null;
    firstContactWithin7Days: ReportRate;
  };
  /** Média de dias na etapa de origem das movimentações do Período (13.14). */
  averageDaysByStage: ReportStageDuration[];
  /** Visitantes de V atrasados agora (13.15). */
  overdue: number;
  /** Só para o Gestor (13.16); `null` para o Acolhedor. */
  byResponsible: ReportResponsibleRow[] | null;
};

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortById<T extends { id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => compareIds(a.id, b.id));
}

function compareStages(a: ReportStage, b: ReportStage): number {
  return compareIds(a.workflowId, b.workflowId) || a.position - b.position || compareIds(a.id, b.id);
}

function rate(count: number, cohortSize: number): ReportRate {
  return { count, percent: cohortSize === 0 ? null : (count * 100) / cohortSize };
}

/** Mediana de números já ordenados, ou `null` se a lista for vazia. */
function medianOfSorted(sorted: readonly number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[mid - 1] ?? 0) + upper) / 2;
}

function roundTo1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Calcula o relatório de `actor` sobre `data` (design: "Relatórios (`computeReport`)").
 *
 * Escopo:
 * - V: Gestor → todos os visitantes, ou só os do Responsável do filtro; Acolhedor → só os
 *   dele. Sobre esse conjunto, os filtros de Workflow e de Tags (qualquer uma das escolhidas).
 * - K e M (contatos e movimentações): sobre visitantes que passam em Workflow e Tags, com data
 *   no Período e, para o Acolhedor ou com filtro de Responsável, feitos por essa pessoa, mesmo
 *   que o visitante tenha outro Responsável hoje.
 * - C: visitantes de V com `firstVisitDate` no Período.
 *
 * `now` só é usado em "Atrasados agora". Lança `RangeError` se `filters.period` for inválido.
 */
export function computeReport(data: ReportData, filters: ReportFilters, actor: Actor, now: Date): Report {
  const period = filters.period;
  const bounds = periodBounds(period);
  const buckets = subperiods(period);
  const inPeriod = (at: Date): boolean => {
    const t = at.getTime();
    return t >= bounds.start && t < bounds.end; // NaN fica de fora
  };
  const inPeriodDate = (date: string): boolean => isCalendarDate(date) && date >= period.from && date <= period.to;

  const visitors = sortById(data.visitors);
  const stages = sortById(data.stages);
  const movements = sortById(data.movements);
  const contacts = sortById(data.contacts);
  const users = sortById(data.users);
  const stageById = new Map(stages.map((s) => [s.id, s]));

  // Filtros de Workflow e Tags, que valem para V, K e M.
  const workflowId = filters.workflowId ?? null;
  const tagIds = filters.tagIds ?? [];
  const tagFilter = tagIds.length > 0 ? new Set(tagIds) : null;
  const matchingIds = new Set(
    visitors
      .filter(
        (v) =>
          (workflowId === null || v.workflowId === workflowId) &&
          (tagFilter === null || v.tagIds.some((tagId) => tagFilter.has(tagId))),
      )
      .map((v) => v.id),
  );

  // Pessoa do escopo: o próprio Acolhedor ou o Responsável escolhido pelo Gestor.
  const person = actor.role === 'gestor' ? (filters.responsibleId ?? null) : actor.userId;
  const byPerson = (userId: string | null): boolean => person === null || userId === person;

  const scoped = visitors.filter((v) => matchingIds.has(v.id) && byPerson(v.responsibleId));
  const scopedIds = new Set(scoped.map((v) => v.id));
  const scopedContacts = contacts.filter(
    (c) => matchingIds.has(c.visitorId) && inPeriod(c.createdAt) && byPerson(c.authorId),
  );
  const scopedMovements = movements.filter(
    (m) => matchingIds.has(m.visitorId) && inPeriod(m.createdAt) && byPerson(m.actorId),
  );
  const cohort = scoped.filter((v) => inPeriodDate(v.firstVisitDate));

  // Participantes (13.7): visitantes de V com alguma atividade no Período.
  const participantIds = new Set(cohort.map((v) => v.id));
  for (const record of [...scopedMovements, ...scopedContacts]) {
    if (scopedIds.has(record.visitorId)) participantIds.add(record.visitorId);
  }

  // Visitantes por etapa agora (13.8).
  const countByStage = new Map<string, number>();
  for (const v of scoped) countByStage.set(v.stageId, (countByStage.get(v.stageId) ?? 0) + 1);
  const visitorsByStage: ReportStageCount[] = stages
    .filter((s) => workflowId === null || s.workflowId === workflowId)
    .sort(compareStages)
    .map((s) => ({
      stageId: s.id,
      workflowId: s.workflowId,
      name: s.name,
      position: s.position,
      count: countByStage.get(s.id) ?? 0,
    }));

  // Movimentações por status (13.9).
  const movementsByStatus: Record<MovementStatus, number> = { avancou: 0, retrocedeu: 0, concluiu: 0, encerrou: 0 };
  for (const m of scopedMovements) movementsByStatus[m.movementStatus] += 1;

  // Novos por subperíodo (13.10). Toda data de C cai em exatamente um balde.
  const newBySubperiod: ReportSubperiodCount[] = buckets.map((b) => ({ from: b.from, to: b.to, count: 0 }));
  for (const v of cohort) {
    const bucket = findBucket(newBySubperiod, v.firstVisitDate);
    if (bucket !== undefined) bucket.count += 1;
  }

  // Taxas de retorno, integração e desistência (13.11, 13.12).
  const movedToReturn = new Set<string>();
  const movedToDone = new Set<string>();
  const movedToDropped = new Set<string>();
  for (const m of scopedMovements) {
    if (m.toPosition !== null && m.toPosition >= 1) movedToReturn.add(m.visitorId);
    if (m.toKind === 'done') movedToDone.add(m.visitorId);
    if (m.toKind === 'dropped') movedToDropped.add(m.visitorId);
  }
  let returned = 0;
  let integrated = 0;
  let dropped = 0;
  for (const v of cohort) {
    const stage = stageById.get(v.stageId);
    if ((stage !== undefined && stage.position >= 1) || movedToReturn.has(v.id)) returned += 1;
    if (stage?.kind === 'done' || movedToDone.has(v.id)) integrated += 1;
    if (stage?.kind === 'dropped' || movedToDropped.has(v.id)) dropped += 1;
  }

  // Eficiência dos contatos (13.13).
  const firstContactAt = new Map<string, number>();
  for (const c of scopedContacts) {
    const t = c.createdAt.getTime();
    const current = firstContactAt.get(c.visitorId);
    if (current === undefined || t < current) firstContactAt.set(c.visitorId, t);
  }
  const dayStartCache = new Map<string, number>();
  const delaysMs: number[] = [];
  let within7Days = 0;
  for (const v of cohort) {
    const contactAt = firstContactAt.get(v.id);
    if (contactAt === undefined) continue;
    let dayStart = dayStartCache.get(v.firstVisitDate);
    if (dayStart === undefined) {
      dayStart = startOfDayInSaoPaulo(v.firstVisitDate);
      dayStartCache.set(v.firstVisitDate, dayStart);
    }
    const delay = Math.max(0, contactAt - dayStart);
    delaysMs.push(delay);
    if (delay <= FIRST_CONTACT_MAX_DAYS * DAY_MS) within7Days += 1;
  }
  const medianMs = medianOfSorted(delaysMs.sort((a, b) => a - b));

  // Tempo médio por etapa de origem (13.14).
  const durations = new Map<string, { totalMs: number; count: number }>();
  for (const m of scopedMovements) {
    if (m.fromStageId === null || m.fromStageEnteredAt === null) continue;
    const ms = m.createdAt.getTime() - m.fromStageEnteredAt.getTime();
    if (!Number.isFinite(ms)) continue;
    const entry = durations.get(m.fromStageId) ?? { totalMs: 0, count: 0 };
    entry.totalMs += Math.max(0, ms);
    entry.count += 1;
    durations.set(m.fromStageId, entry);
  }
  const averageDaysByStage: ReportStageDuration[] = [...durations.entries()]
    .sort(([a], [b]) => {
      const stageA = stageById.get(a);
      const stageB = stageById.get(b);
      if (stageA !== undefined && stageB !== undefined) return compareStages(stageA, stageB);
      if (stageA !== undefined || stageB !== undefined) return stageA !== undefined ? -1 : 1;
      return compareIds(a, b);
    })
    .map(([stageId, { totalMs, count }]) => ({
      stageId,
      name: stageById.get(stageId)?.name ?? null,
      movements: count,
      averageDays: totalMs / count / DAY_MS,
    }));

  // Atrasados agora (13.15).
  const overdueIds = new Set<string>();
  for (const v of scoped) {
    const stage = stageById.get(v.stageId);
    if (stage !== undefined && isOverdue(stage, v.stageEnteredAt, now)) overdueIds.add(v.id);
  }

  return {
    period: { preset: period.preset, from: period.from, to: period.to },
    empty: scoped.length === 0 && scopedContacts.length === 0 && scopedMovements.length === 0,
    participants: participantIds.size,
    newVisitors: cohort.length,
    visitorsByStage,
    movementsByStatus,
    movementsTotal: scopedMovements.length,
    newBySubperiod,
    returnRate: rate(returned, cohort.length),
    integrationRate: rate(integrated, cohort.length),
    dropoutRate: rate(dropped, cohort.length),
    contacts: {
      total: scopedContacts.length,
      medianDaysToFirstContact: medianMs === null ? null : roundTo1(medianMs / DAY_MS),
      firstContactWithin7Days: rate(within7Days, cohort.length),
    },
    averageDaysByStage,
    overdue: overdueIds.size,
    byResponsible:
      actor.role === 'gestor' ? responsibleRows(users, scoped, overdueIds, scopedContacts, scopedMovements) : null,
  };
}

/** Balde que contém `date`. Os baldes estão em ordem, sem lacuna, e cobrem o Período. */
function findBucket(buckets: ReportSubperiodCount[], date: string): ReportSubperiodCount | undefined {
  let lo = 0;
  let hi = buckets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((buckets[mid]?.to ?? '') < date) lo = mid + 1;
    else hi = mid;
  }
  const bucket = buckets[lo];
  return bucket !== undefined && bucket.from <= date && date <= bucket.to ? bucket : undefined;
}

const nameCollator = new Intl.Collator('pt-BR');

/** Usuários por nome; depois ids sem usuário; "Sem responsável" por último. */
function compareRows(a: ReportResponsibleRow, b: ReportResponsibleRow): number {
  if ((a.userId === null) !== (b.userId === null)) return a.userId === null ? 1 : -1;
  if ((a.name === null) !== (b.name === null)) return a.name === null ? 1 : -1;
  return nameCollator.compare(a.name ?? '', b.name ?? '') || compareIds(a.userId ?? '', b.userId ?? '');
}

/** Tabela por Responsável (13.16). */
function responsibleRows(
  users: readonly ReportUser[],
  scoped: readonly ReportVisitor[],
  overdueIds: ReadonlySet<string>,
  scopedContacts: readonly ReportContact[],
  scopedMovements: readonly ReportMovement[],
): ReportResponsibleRow[] {
  const nameById = new Map(users.map((u) => [u.id, u.name]));
  const rows = new Map<string | null, ReportResponsibleRow>();
  const row = (userId: string | null): ReportResponsibleRow => {
    let current = rows.get(userId);
    if (current === undefined) {
      const name = userId === null ? null : (nameById.get(userId) ?? null);
      current = { userId, name, assigned: 0, contacts: 0, movements: 0, overdue: 0 };
      rows.set(userId, current);
    }
    return current;
  };
  for (const u of users) row(u.id);
  row(null);
  for (const v of scoped) {
    const r = row(v.responsibleId);
    r.assigned += 1;
    if (overdueIds.has(v.id)) r.overdue += 1;
  }
  for (const c of scopedContacts) row(c.authorId).contacts += 1;
  for (const m of scopedMovements) row(m.actorId).movements += 1;
  return [...rows.values()].sort(compareRows);
}
