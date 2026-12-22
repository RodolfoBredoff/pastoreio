// Geradores fast-check de cenários de relatório coerentes, só para testes (tarefa 14.2; usados
// nas Properties 22–26). O nome `*.testutil.ts` deixa o arquivo fora do `vitest run`, mas
// dentro do typecheck.
//
// Um cenário (`ReportScenario`) traz uma Organização (usuários, tags, workflows e etapas), os
// dados que a API passaria a `computeReport` (`ReportData`), filtros, ator e `now`. Tudo gira em
// torno de uma data âncora sorteada em `ANCHOR_DATES` (horário de verão de 2017–2019, virada do
// ano, 29/02), e um quarto dos instantes cai exatamente no primeiro milissegundo de um dia em
// São Paulo, ou 1 ms antes ou depois, para exercitar as bordas do Período.
//
// Coerência garantida (conferida no teste de sanidade, reference.sanity.test.ts):
// - ids únicos em cada lista;
// - todo visitante está numa etapa existente do próprio workflow;
// - o Responsável é um usuário de `data.users` ou vazio. Remover um usuário zera o
//   `responsible_id` (design, Data Models), então ids removidos só aparecem como autor ou ator;
// - as movimentações de um visitante formam o caminho dele até a etapa atual, em ordem de
//   tempo: cada uma sai da etapa em que ele estava, tem `toPosition`, `toKind` e status de
//   acordo com as etapas (`movementStatus`), `fromStageEnteredAt` é a chegada à etapa de origem,
//   e `stageEnteredAt` é a última chegada;
// - contatos e movimentações apontam para visitantes existentes e todo instante é ≤ `now`.
//
// Opções (`ReportScenarioOptions`):
// - `maxVisitors` (padrão 30): limite de visitantes; cada um tem até 4 movimentações e
//   3 contatos.
// - `actorRole`: fixa o perfil do ator; sem ela, sai Gestor ou Acolhedor.
// - `avoidReassignedContacts` (padrão false): contatos e movimentações feitos por um Acolhedor
//   só aparecem em visitantes dos quais ele é o Responsável hoje. Ver a ressalva (b).
// - `includeIncompleteMovements` (padrão true): permite movimentações vindas de uma etapa
//   excluída (fora de `data.stages`), sem `fromStageId`, sem `fromStageEnteredAt` ou sem
//   `toPosition` e `toKind`, como em dados migrados.
//
// Ressalvas para as propriedades (tarefas 14.3 e 14.4):
// (a) Property 23: sem Workflow escolhido, `visitorsByStage` lista as etapas de todos os
//     workflows de `data.stages` (leitura 8 de compute.ts). Para que `computeReport(dados,
//     filtros)` seja igual a `computeReport(dados restritos, filtros sem Workflow e Tags)`, os
//     dados restritos também precisam ter em `stages` só as etapas do Workflow escolhido.
// (b) Property 22: contatos e movimentações contam pelo autor mesmo quando o visitante hoje é de
//     outro Responsável, mas passam pelos filtros de Workflow e Tags desse visitante (leitura 1).
//     Então alterar o workflow ou as tags de um visitante de outro Responsável muda o relatório
//     de um Acolhedor que fez registros nele, quando há filtro de Workflow ou Tags. Com
//     `avoidReassignedContacts: true` os dados gerados não têm esses registros (as alterações
//     que o próprio teste fizer também precisam evitá-los).
import * as fc from 'fast-check';
import { movementStatus } from '../movement';
import type { Actor, Role } from '../policy';
import type { StageKind } from '../types';
import type {
  ReportContact,
  ReportData,
  ReportFilters,
  ReportMovement,
  ReportStage,
  ReportUser,
  ReportVisitor,
} from './compute';
import type { Period } from './periods';
import { saoPauloDayStart } from './reference.testutil';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_STAGES = 5;

/** Datas em volta das quais cada cenário é gerado (instantes e Períodos até ~2 meses de distância). */
export const ANCHOR_DATES: readonly string[] = [
  '2017-10-15', // começo do horário de verão: o dia começa à 01:00 e tem 23 h
  '2018-02-17', // fim do horário de verão: dia de 25 h
  '2018-11-04', // começo adiado por causa da eleição (dia de 23 h)
  '2019-02-16', // último dia de 25 h; o horário de verão acabou em 2019-02-17
  '2025-12-31', // virada do ano; a semana ISO de 2025-12-29 a 2026-01-04 cruza o ano
  '2024-02-29', // ano bissexto
  '2026-06-15', // data comum, sem horário de verão
];

// Ids com maiúsculas e números para que a ordem por unidade de código (a das leituras) difira da
// ordem alfabética e da ordem de criação.
const WORKFLOW_IDS = ['wf-a', 'WF-b', 'wf-C', 'wf-10', 'wf-9'] as const;
const STAGE_LETTERS = ['a', 'B', 'c', 'D', 'e', 'F'] as const;
// Nomes repetidos, com acento e com caixa diferente, para a ordem da tabela por Responsável.
const USER_NAMES = ['Ana', 'ana', 'Álvaro', 'Bruno', 'Érica', 'Eduardo', 'Zé', 'Ana'] as const;

export type ReportOrg = {
  orgId: string;
  gestorIds: readonly string[];
  acolhedorIds: readonly string[];
  /** Usuários removidos: não estão em `users`, mas continuam como autor ou ator de registros. */
  removedUserIds: readonly string[];
  /** Gestores e Acolhedores, como em `ReportData.users`. */
  users: readonly ReportUser[];
  tagIds: readonly string[];
  /** O primeiro tem pelo menos uma etapa; os outros podem não ter nenhuma. */
  workflowIds: readonly string[];
  /** Etapas de todos os workflows, como em `ReportData.stages`, com posições 0..n-1. */
  stages: readonly ReportStage[];
  /** Etapas excluídas (no máximo uma por workflow): só aparecem como `fromStageId`. */
  deletedStages: readonly ReportStage[];
};

export type ReportScenario = {
  org: ReportOrg;
  /** Data âncora do cenário, de `ANCHOR_DATES`. */
  anchor: string;
  data: ReportData;
  filters: ReportFilters;
  actor: Actor;
  now: Date;
};

export type ReportScenarioOptions = {
  maxVisitors?: number;
  actorRole?: Role;
  avoidReassignedContacts?: boolean;
  includeIncompleteMovements?: boolean;
};

function pick<T>(items: readonly T[], n: number): T {
  const item = items[n % items.length];
  if (item === undefined) throw new Error('pick: lista vazia');
  return item;
}

/** `date` ('AAAA-MM-DD') mais `days` dias de calendário. */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const dayStartCache = new Map<string, number>();

/** Primeiro instante do dia em São Paulo, com cache (o gerador pede as mesmas datas muitas vezes). */
function dayStart(date: string): number {
  let start = dayStartCache.get(date);
  if (start === undefined) {
    start = saoPauloDayStart(date);
    dayStartCache.set(date, start);
  }
  return start;
}

// ---------------------------------------------------------------------------------------------
// Períodos e filtros

/** Período de um preset a partir de `ref`, montado à parte de `resolvePeriod`. */
export function presetPeriod(preset: 'week' | 'month' | 'year', ref: string): Period {
  if (preset === 'week') {
    const sinceMonday = (new Date(`${ref}T00:00:00Z`).getUTCDay() + 6) % 7;
    return { preset, from: shiftDate(ref, -sinceMonday), to: shiftDate(ref, 6 - sinceMonday) };
  }
  if (preset === 'month') {
    const from = `${ref.slice(0, 7)}-01`;
    const nextMonth = new Date(`${from}T00:00:00Z`);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    return { preset, from, to: shiftDate(nextMonth.toISOString().slice(0, 10), -1) };
  }
  return { preset, from: `${ref.slice(0, 4)}-01-01`, to: `${ref.slice(0, 4)}-12-31` };
}

/** Período válido perto de `anchor`: semana, mês ou ano de uma data até 10 dias dela, ou personalizado de até 3 meses. */
export function periodArb(anchor: string): fc.Arbitrary<Period> {
  return fc.oneof(
    {
      weight: 3,
      arbitrary: fc
        .record({
          preset: fc.constantFrom('week', 'month', 'year'),
          ref: fc.integer({ min: -10, max: 10 }),
        })
        .map(({ preset, ref }) => presetPeriod(preset, shiftDate(anchor, ref))),
    },
    {
      weight: 1,
      arbitrary: fc
        .tuple(fc.integer({ min: -45, max: 45 }), fc.integer({ min: -45, max: 45 }))
        .map(
          ([a, b]): Period => ({
            preset: 'custom',
            from: shiftDate(anchor, Math.min(a, b)),
            to: shiftDate(anchor, Math.max(a, b)),
          }),
        ),
    },
  );
}

/** Ausente (undefined), `null` ou um valor; os dois primeiros não filtram. */
function optionalArb<T>(value: fc.Arbitrary<T>): fc.Arbitrary<T | null | undefined> {
  return fc.oneof(
    { weight: 2, arbitrary: fc.constant(undefined) },
    { weight: 1, arbitrary: fc.constant(null) },
    { weight: 3, arbitrary: value },
  );
}

/**
 * Filtros sobre `org`: Período perto de `anchor`; Workflow, Tags e Responsável ausentes, `null`
 * ou com ids da Organização, inclusive ids inexistentes, lista de tags vazia e usuários removidos.
 * O Responsável também sai para o Acolhedor, que deve ignorá-lo (leitura 10).
 */
export function filtersArb(org: ReportOrg, anchor: string): fc.Arbitrary<ReportFilters> {
  return fc.record({
    period: periodArb(anchor),
    workflowId: optionalArb(
      fc.oneof(
        { weight: 4, arbitrary: fc.constantFrom(...org.workflowIds) },
        { weight: 1, arbitrary: fc.constant('wf-inexistente') },
      ),
    ),
    tagIds: optionalArb(fc.subarray([...org.tagIds, 'tag-inexistente'])),
    responsibleId: optionalArb(fc.constantFrom(...org.gestorIds, ...org.acolhedorIds, ...org.removedUserIds)),
  });
}

/** Ator da Organização: um Gestor ou um Acolhedor de `org` (o perfil pode ser fixado). */
export function actorArb(org: ReportOrg, role?: Role): fc.Arbitrary<Actor> {
  const roleArb = role === undefined ? fc.constantFrom<Role>('gestor', 'acolhedor') : fc.constant(role);
  return roleArb.chain((r) =>
    fc
      .constantFrom(...(r === 'gestor' ? org.gestorIds : org.acolhedorIds))
      .map((userId): Actor => ({ userId, orgId: org.orgId, role: r })),
  );
}

// ---------------------------------------------------------------------------------------------
// Organização

type WorkflowSeed = {
  letters: string[];
  kinds: StageKind[];
  expectedDays: (number | null)[];
  deletedPosition: number | null;
};

function workflowSeedArb(minStages: number): fc.Arbitrary<WorkflowSeed> {
  const kindArb = fc.oneof(
    { weight: 2, arbitrary: fc.constant<StageKind>('open') },
    { weight: 1, arbitrary: fc.constant<StageKind>('done') },
    { weight: 1, arbitrary: fc.constant<StageKind>('dropped') },
  );
  return fc.record({
    // A ordem sorteada das letras é a ordem das posições; os ids não seguem a posição.
    letters: fc.shuffledSubarray([...STAGE_LETTERS], { minLength: minStages, maxLength: MAX_STAGES }),
    kinds: fc.array(kindArb, { minLength: MAX_STAGES, maxLength: MAX_STAGES }),
    // Prazo de 1 a 10 dias (o DDL aceita 1 a 365) ou sem prazo, em qualquer tipo de etapa.
    expectedDays: fc.array(fc.option(fc.integer({ min: 1, max: 10 }), { nil: null, freq: 3 }), {
      minLength: MAX_STAGES,
      maxLength: MAX_STAGES,
    }),
    deletedPosition: fc.option(fc.nat({ max: MAX_STAGES }), { nil: null }),
  });
}

/** Organização com 1–2 Gestores, 1–4 Acolhedores, 0–2 usuários removidos, 0–4 tags e 1–3 workflows. */
export function reportOrgArb(): fc.Arbitrary<ReportOrg> {
  return fc
    .record({
      gestorNames: fc.array(fc.nat(), { minLength: 1, maxLength: 2 }),
      acolhedorNames: fc.array(fc.nat(), { minLength: 1, maxLength: 4 }),
      removedCount: fc.nat({ max: 2 }),
      tagCount: fc.nat({ max: 4 }),
      workflowIds: fc.shuffledSubarray([...WORKFLOW_IDS], { minLength: 1, maxLength: 3 }),
      workflowSeeds: fc.tuple(workflowSeedArb(1), workflowSeedArb(0), workflowSeedArb(0)),
    })
    .map((seed): ReportOrg => {
      const gestorIds = seed.gestorNames.map((_, i) => `g${i + 1}`);
      const acolhedorIds = seed.acolhedorNames.map((_, i) => `a${i + 1}`);
      const users: ReportUser[] = [
        ...seed.gestorNames.map((n, i) => ({ id: `g${i + 1}`, name: pick(USER_NAMES, n) })),
        ...seed.acolhedorNames.map((n, i) => ({ id: `a${i + 1}`, name: pick(USER_NAMES, n) })),
      ];
      const stages: ReportStage[] = [];
      const deletedStages: ReportStage[] = [];
      seed.workflowIds.forEach((workflowId, w) => {
        const ws = pick(seed.workflowSeeds, w);
        ws.letters.forEach((letter, position) => {
          stages.push({
            id: `${workflowId}/${letter}`,
            workflowId,
            name: `Etapa ${position + 1}`,
            position,
            kind: position === 0 ? 'open' : (ws.kinds[position] ?? 'open'),
            expectedDays: ws.expectedDays[position] ?? null,
          });
        });
        if (ws.deletedPosition !== null && ws.letters.length > 0) {
          deletedStages.push({
            id: `${workflowId}/x`,
            workflowId,
            name: 'Etapa excluída',
            position: Math.min(ws.deletedPosition, ws.letters.length),
            kind: 'open',
            expectedDays: null,
          });
        }
      });
      return {
        orgId: 'org-1',
        gestorIds,
        acolhedorIds,
        removedUserIds: Array.from({ length: seed.removedCount }, (_, i) => `x${i + 1}`),
        users,
        tagIds: Array.from({ length: seed.tagCount }, (_, i) => `t${i + 1}`),
        workflowIds: seed.workflowIds,
        stages,
        deletedStages,
      };
    });
}

// ---------------------------------------------------------------------------------------------
// Dados

/** Instante: um dia relativo a uma data base e a hora nesse dia em São Paulo. */
type InstantSeed = { days: number; at: 'start' | 'justBefore' | 'justAfter' | number };

function instantSeedArb(minDays: number, maxDays: number): fc.Arbitrary<InstantSeed> {
  return fc.record({
    days: fc.integer({ min: minDays, max: maxDays }),
    at: fc.oneof(
      { weight: 1, arbitrary: fc.constantFrom('start', 'justBefore', 'justAfter') },
      { weight: 3, arbitrary: fc.integer({ min: 0, max: DAY_MS - 1 }) },
    ),
  });
}

/** Epoch ms: primeiro instante (em São Paulo) de `baseDate + days`, 1 ms antes, 1 ms depois ou mais `at` ms. */
function instantAt(baseDate: string, seed: InstantSeed): number {
  const start = dayStart(shiftDate(baseDate, seed.days));
  if (seed.at === 'start') return start;
  if (seed.at === 'justBefore') return start - 1;
  if (seed.at === 'justAfter') return start + 1;
  return start + seed.at;
}

type MoveSeed = { stage: number; at: InstantSeed; actor: number; incomplete: number };
type ContactSeed = { at: InstantSeed; author: number };
type VisitorSeed = {
  key: number;
  workflow: number;
  stage: number;
  origin: number;
  firstVisit: number;
  responsible: number;
  tags: number[];
  start: InstantSeed;
  moves: MoveSeed[];
  contacts: ContactSeed[];
};

const visitorSeedArb: fc.Arbitrary<VisitorSeed> = fc.record({
  key: fc.integer({ min: 1, max: 999 }),
  workflow: fc.nat(),
  stage: fc.nat(),
  origin: fc.nat({ max: 4 }), // 0: começa numa etapa excluída, se houver e se ele se mover
  firstVisit: fc.integer({ min: -25, max: 25 }), // dias a partir da âncora
  responsible: fc.nat(),
  tags: fc.array(fc.nat(), { maxLength: 3 }),
  start: instantSeedArb(-3, 3), // chegada à primeira etapa, perto da primeira visita
  moves: fc.array(
    fc.record({
      stage: fc.nat(),
      at: instantSeedArb(0, 10), // dias depois da movimentação anterior
      actor: fc.nat(),
      incomplete: fc.nat({ max: 15 }), // 0, 1 e 2: algum campo vazio (ver buildData)
    }),
    { maxLength: 4 },
  ),
  contacts: fc.array(fc.record({ at: instantSeedArb(-2, 12), author: fc.nat() }), { maxLength: 3 }),
});

function buildData(
  org: ReportOrg,
  anchor: string,
  seeds: readonly VisitorSeed[],
  options: ReportScenarioOptions,
): ReportData {
  const includeIncomplete = options.includeIncompleteMovements ?? true;
  const workflowsWithStages = org.workflowIds.filter((w) => org.stages.some((s) => s.workflowId === w));
  const responsiblePool: (string | null)[] = [null, ...org.gestorIds, ...org.acolhedorIds];
  const authorPool: (string | null)[] = [null, ...org.gestorIds, ...org.acolhedorIds, ...org.removedUserIds];
  const visitors: ReportVisitor[] = [];
  const movements: ReportMovement[] = [];
  const contacts: ReportContact[] = [];

  for (const seed of seeds) {
    const id = `v${seed.key}`;
    const workflowId = pick(workflowsWithStages, seed.workflow);
    const workflowStages = org.stages.filter((s) => s.workflowId === workflowId);
    const deleted = org.deletedStages.find((s) => s.workflowId === workflowId);
    const responsibleId = pick(responsiblePool, seed.responsible);
    const firstVisitDate = shiftDate(anchor, seed.firstVisit);
    const authorFor = (n: number): string | null => {
      const author = pick(authorPool, n);
      const otherAcolhedor = author !== null && org.acolhedorIds.includes(author) && author !== responsibleId;
      return options.avoidReassignedContacts === true && otherAcolhedor ? responsibleId : author;
    };

    let current =
      includeIncomplete && deleted !== undefined && seed.origin === 0 && seed.moves.length > 0
        ? deleted
        : pick(workflowStages, seed.stage);
    let enteredAt = instantAt(firstVisitDate, seed.start);
    let dayCursor = seed.start.days;
    for (const [i, move] of seed.moves.entries()) {
      const targets = workflowStages.filter((s) => s.id !== current.id);
      if (targets.length === 0) break; // workflow de uma etapa só: não há para onde mover
      const next = pick(targets, move.stage);
      dayCursor += move.at.days;
      const createdAt = Math.max(enteredAt, instantAt(firstVisitDate, { days: dayCursor, at: move.at.at }));
      const incomplete = includeIncomplete ? move.incomplete : -1;
      movements.push({
        id: `m${seed.key}-${i + 1}`,
        visitorId: id,
        fromStageId: incomplete === 1 ? null : current.id,
        toPosition: incomplete === 2 ? null : next.position,
        toKind: incomplete === 2 ? null : next.kind,
        movementStatus: movementStatus(current, next),
        fromStageEnteredAt: incomplete === 0 ? null : new Date(enteredAt),
        actorId: authorFor(move.actor),
        createdAt: new Date(createdAt),
      });
      current = next;
      enteredAt = createdAt;
    }

    visitors.push({
      id,
      workflowId,
      stageId: current.id,
      responsibleId,
      tagIds: org.tagIds.length === 0 ? [] : [...new Set(seed.tags.map((n) => pick(org.tagIds, n)))],
      firstVisitDate,
      stageEnteredAt: new Date(enteredAt),
    });
    seed.contacts.forEach((contact, i) => {
      contacts.push({
        id: `c${seed.key}-${i + 1}`,
        visitorId: id,
        authorId: authorFor(contact.author),
        createdAt: new Date(instantAt(firstVisitDate, contact.at)),
      });
    });
  }

  return { visitors, stages: [...org.stages], movements, contacts, users: [...org.users] };
}

/** `ReportData` coerente de `org`, com datas em volta de `anchor`. */
export function reportDataArb(
  org: ReportOrg,
  anchor: string,
  options: ReportScenarioOptions = {},
): fc.Arbitrary<ReportData> {
  return fc
    .uniqueArray(visitorSeedArb, { selector: (s) => s.key, maxLength: options.maxVisitors ?? 30, size: 'max' })
    .map((seeds) => buildData(org, anchor, seeds, options));
}

/** Último instante dos dados (ou o começo do dia âncora, sem dados). */
function latestInstant(data: ReportData, anchor: string): number {
  return Math.max(
    dayStart(anchor),
    ...data.visitors.map((v) => v.stageEnteredAt.getTime()),
    ...data.movements.map((m) => m.createdAt.getTime()),
    ...data.contacts.map((c) => c.createdAt.getTime()),
  );
}

/** Quanto `now` fica depois do último instante dos dados: qualquer ms ou dias inteiros, até 30 dias. */
const nowGapArb = fc.oneof(
  fc.integer({ min: 0, max: 30 * DAY_MS }),
  fc.integer({ min: 0, max: 30 }).map((days) => days * DAY_MS),
);

/** Cenário completo: Organização, dados, filtros, ator e `now` (≥ todo instante dos dados). */
export function reportScenarioArb(options: ReportScenarioOptions = {}): fc.Arbitrary<ReportScenario> {
  return fc.record({ org: reportOrgArb(), anchor: fc.constantFrom(...ANCHOR_DATES) }).chain(({ org, anchor }) =>
    fc
      .record({
        data: reportDataArb(org, anchor, options),
        filters: filtersArb(org, anchor),
        actor: actorArb(org, options.actorRole),
        nowGap: nowGapArb,
      })
      .map(
        ({ data, filters, actor, nowGap }): ReportScenario => ({
          org,
          anchor,
          data,
          filters,
          actor,
          now: new Date(latestInstant(data, anchor) + nowGap),
        }),
      ),
  );
}
