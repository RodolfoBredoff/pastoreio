// Etapas de um workflow (design, "Endpoints"; Req. 5.4–5.10, 5.13). Todas só para o Gestor.
//
// Respostas com `StageJson` de routes/workflows.ts: `{ id, name, position, color, expected_days, kind }`.
// - `POST /api/workflows/:id/stages` `{name, color?, expected_days?, kind?}` → 201 `{ stage }`, depois
//   da última etapa (posição = maior posição + 1, Req. 5.4). No máximo 100 etapas por workflow (422).
// - `PATCH /api/workflows/:id/stages/:stageId` `{name?, color?, expected_days?, kind?}` → 200
//   `{ stage }` (Req. 5.5). `expected_days` é inteiro de 1 a 365 ou `null` (Req. 5.7, 422).
// - `PUT /api/workflows/:id/stages/order` `{stage_ids}` → 200 `{ stages }` na ordem nova. Só aceita a
//   lista com cada etapa do workflow exatamente uma vez (`validateOrder`, Req. 5.8); senão 422 e nada
//   muda.
// - `DELETE /api/workflows/:id/stages/:stageId[?move_to=<etapa>]` → 200 `{ moved, stages }`, com
//   `moved` visitantes levados ao destino e as etapas que ficaram, com posições 0..n-1. Etapa com
//   visitantes e sem `move_to` → 409 `{ error: "Esta etapa tem N visitante(s). Escolha para qual etapa
//   movê-los.", visitors: N }` (Req. 5.9, tabela de erros do design). `move_to` malformado, igual à
//   própria etapa ou de outro workflow → 422. A última etapa do workflow pode ser excluída se estiver
//   vazia (o workflow fica sem etapas, caso previsto na Req. 6.9); com visitantes, não há destino.
//
// Nome repetido no workflow, sem diferença de maiúsculas e espaços → 23505 da UNIQUE
// (workflow_id, name_key) → 409 (Req. 5.6). Ordem das checagens: workflow ou etapa inexistente, de
// outro workflow ou de outra organização → 404; Acolhedor → 403 (Req. 5.13); corpo inválido → 422.
//
// Criar, reordenar e excluir travam o workflow (`FOR UPDATE`, repos/workflows.ts) antes de ler as
// etapas: duas mudanças simultâneas no mesmo workflow conflitam e o `withTx` repete a segunda.
// O DDL não tem UNIQUE em (workflow_id, position), então as posições novas são gravadas direto.
//
// Excluir com destino (Req. 5.10), por causa do limite de 3.000 linhas por transação do DSQL:
//  1. Uma transação de conferência: workflow, etapa, permissão, destino e quantos visitantes há.
//  2. Lotes de `floor(batchSize / 2)` visitantes (padrão 1.450, ou 2.900 linhas), cada um num
//     `withTx` próprio. Cada visitante ganha um evento `moved` (nomes e posições das duas etapas,
//     `to_kind`, `movement_status` de `movementStatus`, `from_stage_entered_at` com a data de entrada
//     anterior, ator e nome do ator) e vai para o destino com `stage_entered_at = now`.
//  3. Última transação: trava o workflow, confere que a etapa ficou vazia, apaga a etapa e recompacta
//     as posições das outras para 0..n-1 (até 100 linhas). Se entrou visitante na etapa enquanto isso,
//     volta ao passo 2 (até 3 voltas; depois, 503).
// Interrompida, a exclusão deixa a etapa com menos visitantes e os movidos já no destino, cada um com
// o seu evento: um estado coerente. Repetir o DELETE com o mesmo `move_to` continua de onde parou.
import { movementStatus, validateOrder } from '@visitantes/shared/movement';
import { nameKey } from '@visitantes/shared/names';
import {
  idSchema,
  LIMITS,
  parseInput,
  stageCreateSchema,
  stageOrderSchema,
  stageUpdateSchema,
} from '@visitantes/shared/validation';
import { getDb, type Db } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { httpError, parseOrThrow } from '../errors.ts';
import { json } from '../http.ts';
import {
  countStageVisitors,
  deleteStageRow,
  findStage,
  insertStage,
  listStages,
  lockWorkflow,
  moveStageVisitorsBatch,
  updateStage,
  writeStagePositions,
  type StageFields,
  type StageRecord,
  type StageTarget,
  type WorkflowTarget,
} from '../repos/workflows.ts';
import type { RouteContext, RouteHandler } from '../router.ts';
import { assertCanConfigure, checkBatchSize, lockWorkflowOr404, pathId, sessionOf, stageJson } from './workflows.ts';

export const STAGE_MESSAGES = {
  tooMany: `Um workflow tem no máximo ${LIMITS.stagesPerWorkflow} etapas`,
  invalidOrder: 'Envie cada etapa do workflow exatamente uma vez na nova ordem',
  invalidDestination: 'Escolha outra etapa deste workflow como destino',
} as const;

/** 409 da tabela de erros do design (Req. 5.9). */
export function stageHasVisitorsMessage(count: number): string {
  return `Esta etapa tem ${count} visitante(s). Escolha para qual etapa movê-los.`;
}

/** Voltas dos passos 2 e 3 da exclusão antes de desistir com 503. */
export const STAGE_DELETE_MAX_ROUNDS = 3;

function stageTargetOf(ctx: RouteContext, orgId: string): StageTarget {
  return { orgId, workflowId: pathId(ctx, 'id'), stageId: pathId(ctx, 'stageId') };
}

/** `POST /api/workflows/:id/stages` (Gestor). */
export const createStageRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const target: WorkflowTarget = { orgId: actor.orgId, workflowId: pathId(ctx, 'id') };
  const stage = await withTx(getDb(), async (tx) => {
    const head = await lockWorkflowOr404(tx, target);
    assertCanConfigure(actor, head);
    const input = parseOrThrow(stageCreateSchema, ctx.body);
    const stages = await listStages(tx, target);
    if (stages.length >= LIMITS.stagesPerWorkflow) throw httpError.validation(STAGE_MESSAGES.tooMany);
    const position = stages.reduce((max, s) => Math.max(max, s.position), -1) + 1;
    return insertStage(tx, {
      ...target,
      name: input.name,
      nameKey: nameKey(input.name),
      color: input.color,
      expectedDays: input.expected_days,
      kind: input.kind,
      position,
      now: new Date(ctx.now),
    });
  });
  return json(201, { stage: stageJson(stage) });
};

/** `PATCH /api/workflows/:id/stages/:stageId` (Gestor). */
export const updateStageRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const target = stageTargetOf(ctx, actor.orgId);
  const stage = await withTx(getDb(), async (tx) => {
    const head = await lockWorkflowOr404(tx, target);
    if ((await findStage(tx, target)) === null) throw httpError.notFound();
    assertCanConfigure(actor, head);
    const input = parseOrThrow(stageUpdateSchema, ctx.body);
    const changes: Partial<StageFields> = {
      ...(input.name === undefined ? {} : { name: input.name, nameKey: nameKey(input.name) }),
      ...(input.color === undefined ? {} : { color: input.color }),
      ...(input.expected_days === undefined ? {} : { expectedDays: input.expected_days }),
      ...(input.kind === undefined ? {} : { kind: input.kind }),
    };
    const updated = await updateStage(tx, { ...target, changes });
    if (updated === null) throw httpError.notFound();
    return updated;
  });
  return json(200, { stage: stageJson(stage) });
};

/** `PUT /api/workflows/:id/stages/order` (Gestor): `{stage_ids}`. */
export const reorderStagesRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const target: WorkflowTarget = { orgId: actor.orgId, workflowId: pathId(ctx, 'id') };
  const stages = await withTx(getDb(), async (tx) => {
    const head = await lockWorkflowOr404(tx, target);
    assertCanConfigure(actor, head);
    const input = parseOrThrow(stageOrderSchema, ctx.body);
    const current = await listStages(tx, target);
    const order = validateOrder(
      current.map((s) => s.id),
      input.stage_ids,
    );
    if (order === null) throw httpError.validation(STAGE_MESSAGES.invalidOrder, 'stage_ids');
    await writeStagePositions(tx, { ...target, current, orderedIds: order });
    return listStages(tx, target);
  });
  return json(200, { stages: stages.map(stageJson) });
};

/** `move_to` da query: ausente ou vazio → `null`; malformado → 422. */
function moveToOf(ctx: RouteContext): string | null {
  const raw = ctx.query.get('move_to');
  if (raw === null || raw === '') return null;
  const parsed = parseInput(idSchema, raw);
  if (!parsed.ok) throw httpError.validation(STAGE_MESSAGES.invalidDestination, 'move_to');
  return parsed.data;
}

export type StageDeletion =
  | {
      kind: 'deleted';
      /** Visitantes levados ao destino nesta chamada. */
      moved: number;
      /** Etapas que ficaram, com posições 0..n-1. */
      stages: StageRecord[];
      /** Linhas alteradas em cada transação confirmada, na ordem. */
      transactions: number[];
    }
  /** Etapa com visitantes e sem destino (Req. 5.9). */
  | { kind: 'occupied'; count: number };

/**
 * Passos 2 e 3 da exclusão (ver o cabeçalho). Cada lote é um `withTx` próprio e altera no máximo
 * `batchSize` linhas (`floor(batchSize / 2)` visitantes). Não confere permissão: a rota faz isso antes.
 * Etapa, workflow ou destino que sumiram no meio do caminho → 404 ou 422.
 */
export async function deleteStageInBatches(
  db: Db,
  input: {
    target: StageTarget;
    moveTo: string | null;
    actor: { id: string; name: string };
    now: Date;
    batchSize?: number;
  },
): Promise<StageDeletion> {
  const { target, moveTo } = input;
  const perTx = Math.floor(checkBatchSize(input.batchSize) / 2);
  const transactions: number[] = [];
  let moved = 0;

  for (let round = 0; round < STAGE_DELETE_MAX_ROUNDS; round++) {
    if (moveTo !== null) {
      for (;;) {
        const count = await withTx(db, async (tx) => {
          const from = await findStage(tx, target);
          if (from === null) throw httpError.notFound();
          const to = await findStage(tx, { ...target, stageId: moveTo });
          if (to === null) throw httpError.validation(STAGE_MESSAGES.invalidDestination, 'move_to');
          return moveStageVisitorsBatch(tx, {
            orgId: target.orgId,
            workflowId: target.workflowId,
            from,
            to,
            status: movementStatus(from, to),
            actorId: input.actor.id,
            actorName: input.actor.name,
            now: input.now,
            limit: perTx,
          });
        });
        transactions.push(count * 2);
        moved += count;
        if (count < perTx) break;
      }
    }

    const last = await withTx(
      db,
      async (tx): Promise<{ kind: 'deleted'; stages: StageRecord[]; rows: number } | { kind: 'occupied' | 'again'; count: number }> => {
        if ((await lockWorkflow(tx, target)) === null) throw httpError.notFound();
        if ((await findStage(tx, target)) === null) throw httpError.notFound();
        const left = await countStageVisitors(tx, target);
        if (left > 0) return { kind: moveTo === null ? 'occupied' : 'again', count: left };
        await deleteStageRow(tx, target);
        const rest = await listStages(tx, target);
        const changed = await writeStagePositions(tx, { ...target, current: rest, orderedIds: rest.map((s) => s.id) });
        return { kind: 'deleted', stages: await listStages(tx, target), rows: 1 + changed };
      },
    );
    if (last.kind === 'occupied') return { kind: 'occupied', count: last.count };
    if (last.kind === 'deleted') {
      transactions.push(last.rows);
      return { kind: 'deleted', moved, stages: last.stages, transactions };
    }
  }
  throw httpError.busy();
}

/** `DELETE /api/workflows/:id/stages/:stageId?move_to=` (Gestor). `batchSize` só muda nos testes. */
export function createDeleteStageRoute(options: { batchSize?: number } = {}): RouteHandler {
  const batchSize = checkBatchSize(options.batchSize);
  return async (ctx) => {
    const session = sessionOf(ctx);
    const { actor } = session;
    const target = stageTargetOf(ctx, actor.orgId);
    const db = getDb();

    // Passo 1: conferência
    const count = await withTx(db, async (tx) => {
      const head = await lockWorkflowOr404(tx, target);
      if ((await findStage(tx, target)) === null) throw httpError.notFound();
      assertCanConfigure(actor, head);
      const moveTo = moveToOf(ctx);
      if (moveTo !== null && (moveTo === target.stageId || (await findStage(tx, { ...target, stageId: moveTo })) === null)) {
        throw httpError.validation(STAGE_MESSAGES.invalidDestination, 'move_to');
      }
      return countStageVisitors(tx, target);
    });
    const moveTo = moveToOf(ctx);
    if (count > 0 && moveTo === null) return occupied(count);

    const result = await deleteStageInBatches(db, {
      target,
      moveTo,
      actor: { id: actor.userId, name: session.userName },
      now: new Date(ctx.now),
      batchSize,
    });
    if (result.kind === 'occupied') return occupied(result.count);
    return json(200, { moved: result.moved, stages: result.stages.map(stageJson) });
  };
}

function occupied(count: number) {
  return json(409, { error: stageHasVisitorsMessage(count), visitors: count });
}

export const deleteStageRoute: RouteHandler = createDeleteStageRoute();
