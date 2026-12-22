// Workflows da organização (design, "Endpoints"; Req. 5.1, 5.2, 5.3, 5.11, 5.12, 5.13).
//
// Respostas (`WorkflowJson`): `{ id, name, archived_at, stages: StageJson[] }`, com as etapas em
// ordem de posição; `StageJson` é `{ id, name, position, color, expected_days, kind }`.
// - `GET /api/workflows` (Gestor e Acolhedor, que precisa da lista para o quadro) → 200
//   `{ workflows }`: ativos primeiro e depois os arquivados (`archived_at` preenchido), cada grupo por
//   nome. O portal esconde os arquivados do quadro.
// - `POST /api/workflows` `{name, useTemplate?}` (Gestor) → 201 `{ workflow }`. Com
//   `useTemplate: true`, grava as etapas de `WORKFLOW_TEMPLATE_STAGES` (shared/workflow-template.ts,
//   Req. 5.2) na mesma transação; sem ele (padrão `false` do esquema), o workflow nasce sem etapas.
// - `PATCH /api/workflows/:id` `{name}` (Gestor) → 200 `{ workflow }`. Troca `name` e `name_key`.
// - `DELETE /api/workflows/:id` (Gestor) → 200 `{ outcome: 'deleted' }` ou
//   `{ outcome: 'archived', workflow }` (ver "Remover" abaixo).
//
// Nome único só entre os workflows ativos da organização, sem diferença de maiúsculas e espaços
// (Req. 5.3): a UNIQUE (organization_id, name_key, unique_slot) com `unique_slot = 'active'` nos ativos
// e o próprio id nos arquivados. Repetido → 23505 → 409 "Já existe um workflow, etapa ou tag com este
// nome" (errors.ts). Arquivar libera o nome; renomear um arquivado nunca conflita.
//
// Ordem das checagens (matriz de permissões, `workflow.configure`): id malformado, inexistente ou de
// outra organização → 404 (Req. 2.4); Acolhedor → 403 (Req. 5.13), antes de validar o corpo; corpo
// inválido → 422 com a mensagem do campo.
//
// Remover (Req. 5.11, 5.12), em transações separadas:
//  1. Trava o workflow, confere a permissão e decide. Tem visitante publicado (`visible = true`) ou
//     importação `running` de menos de 15 min → só arquiva (`archived_at` e `unique_slot = id`), mantém
//     os dados e responde `archived`. O cadastro de visitantes recusa workflow arquivado (tarefa 11.1).
//     Caso contrário, arquiva também, já nesta transação, e segue para a exclusão. Assim o workflow
//     some da lista de ativos, libera o nome e não recebe visitantes enquanto a exclusão anda.
//  2. `purgeArchivedWorkflow`: apaga, em lotes de até `batchSize` linhas (padrão 2.900, abaixo das
//     3.000 do DSQL), cada um num `withTx` próprio e nesta ordem: `visitor_tags`, `notes` e
//     `visitor_events` dos visitantes não publicados (sobras de importação), esses visitantes (só os
//     que já não têm filhos, para nada ficar órfão) e os registros de `imports` do workflow.
//  3. Última transação: trava o workflow de novo e confere que não sobrou visitante. Sem nenhum, apaga
//     as etapas e o workflow (até 101 linhas: no máximo 100 etapas por workflow). Com visitante
//     publicado (criado entre o passo 1 e aqui), não apaga nada e responde `archived`. Só com sobra
//     não publicada, repete os passos 2 e 3 (até 3 voltas; depois, 503).
// Interrompida em qualquer ponto (timeout da Lambda, 503), a exclusão deixa um workflow arquivado
// com menos sobras de importação, um estado coerente. Repetir o DELETE refaz o passo 1 (sem visitante
// publicado, segue para a exclusão) e continua de onde parou. Visitante publicado nunca é apagado
// aqui: workflow com visitantes é arquivado (Req. 5.12).
import { nameKey } from '@visitantes/shared/names';
import { authorize, type Actor } from '@visitantes/shared/policy';
import { idSchema, parseInput, workflowCreateSchema, workflowUpdateSchema } from '@visitantes/shared/validation';
import { WORKFLOW_TEMPLATE_STAGES } from '@visitantes/shared/workflow-template';
import type { AuthSession } from '../auth/session.ts';
import { getDb, type Db, type SqlClient } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { assertAllowed, httpError, parseOrThrow } from '../errors.ts';
import { json } from '../http.ts';
import {
  archiveWorkflow,
  countWorkflowVisitors,
  deleteChildlessHiddenVisitors,
  deleteHiddenVisitorChildren,
  deleteStagesAndWorkflow,
  deleteWorkflowImports,
  findWorkflow,
  hasRunningImport,
  hasVisibleVisitors,
  insertStage,
  insertWorkflow,
  listWorkflows,
  lockWorkflow,
  renameWorkflow,
  VISITOR_CHILD_TABLES,
  type StageRecord,
  type WorkflowHead,
  type WorkflowRecord,
  type WorkflowTarget,
} from '../repos/workflows.ts';
import type { RouteContext, RouteHandler } from '../router.ts';

/** Linhas alteradas por transação nos lotes: abaixo das 3.000 do DSQL (design, "Limites por transação"). */
export const WORKFLOW_BATCH_ROWS = 2_900;
/** Importação `running` mais nova que isto ainda está gravando (design, "Importação de planilha"). */
export const RUNNING_IMPORT_MAX_AGE_MS = 15 * 60_000;
/** Voltas dos passos 2 e 3 da exclusão antes de desistir com 503. */
export const PURGE_MAX_ROUNDS = 3;

export type StageJson = {
  id: string;
  name: string;
  position: number;
  color: string;
  expected_days: number | null;
  kind: string;
};

export type WorkflowJson = { id: string; name: string; archived_at: string | null; stages: StageJson[] };

export function stageJson(stage: StageRecord): StageJson {
  return {
    id: stage.id,
    name: stage.name,
    position: stage.position,
    color: stage.color,
    expected_days: stage.expectedDays,
    kind: stage.kind,
  };
}

export function workflowJson(workflow: WorkflowRecord): WorkflowJson {
  return {
    id: workflow.id,
    name: workflow.name,
    archived_at: workflow.archivedAt === null ? null : workflow.archivedAt.toISOString(),
    stages: workflow.stages.map(stageJson),
  };
}

/**
 * Sessão da rota autenticada. O pipeline já garante que existe. (Importar `requireSession` de
 * router.ts criaria um ciclo entre router.ts e este arquivo.)
 */
export function sessionOf(ctx: RouteContext): AuthSession {
  if (ctx.auth === null) throw httpError.unauthorized();
  return ctx.auth;
}

/** Id do caminho (`:id`, `:stageId`). Malformado: o mesmo 404 de um registro inexistente. */
export function pathId(ctx: RouteContext, name: string): string {
  const parsed = parseInput(idSchema, ctx.params[name]);
  if (!parsed.ok) throw httpError.notFound();
  return parsed.data;
}

/** Trava o workflow da organização do ator; 404 se não existe ou é de outra organização. */
export async function lockWorkflowOr404(tx: SqlClient, target: WorkflowTarget): Promise<WorkflowHead> {
  const head = await lockWorkflow(tx, target);
  if (head === null) throw httpError.notFound();
  return head;
}

/** `workflow.configure`: o Acolhedor recebe 403 (Req. 5.13). */
export function assertCanConfigure(actor: Actor, workflow: { organizationId: string }): void {
  assertAllowed(authorize(actor, 'workflow.configure', { orgId: workflow.organizationId }));
}

/** Tamanho do lote: inteiro de 2 (um visitante movido são 2 linhas) a `WORKFLOW_BATCH_ROWS`. */
export function checkBatchSize(batchSize: number = WORKFLOW_BATCH_ROWS): number {
  if (!Number.isInteger(batchSize) || batchSize < 2 || batchSize > WORKFLOW_BATCH_ROWS) {
    throw new RangeError(`batchSize deve ser um inteiro de 2 a ${WORKFLOW_BATCH_ROWS}`);
  }
  return batchSize;
}

function workflowOrNotFound(workflow: WorkflowRecord | null): WorkflowRecord {
  if (workflow === null) throw httpError.notFound();
  return workflow;
}

/** `GET /api/workflows`: workflows da organização com as etapas, para qualquer perfil. */
export const listWorkflowsRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const workflows = await withTx(getDb(), (tx) => listWorkflows(tx, actor.orgId));
  return json(200, { workflows: workflows.map(workflowJson) });
};

/** `POST /api/workflows` (Gestor): `{name, useTemplate?}`. */
export const createWorkflowRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  assertAllowed(authorize(actor, 'workflow.configure', { orgId: actor.orgId }));
  const input = parseOrThrow(workflowCreateSchema, ctx.body);
  const now = new Date(ctx.now);
  const workflow = await withTx(getDb(), async (tx): Promise<WorkflowRecord> => {
    const head = await insertWorkflow(tx, {
      orgId: actor.orgId,
      name: input.name,
      nameKey: nameKey(input.name),
      createdBy: actor.userId,
      now,
    });
    const stages: StageRecord[] = [];
    if (input.useTemplate) {
      for (const [position, spec] of WORKFLOW_TEMPLATE_STAGES.entries()) {
        stages.push(
          await insertStage(tx, {
            orgId: actor.orgId,
            workflowId: head.id,
            name: spec.name,
            nameKey: nameKey(spec.name),
            color: spec.color,
            expectedDays: spec.expectedDays,
            kind: spec.kind,
            position,
            now,
          }),
        );
      }
    }
    return { ...head, stages };
  });
  return json(201, { workflow: workflowJson(workflow) });
};

/** `PATCH /api/workflows/:id` (Gestor): `{name}`. */
export const updateWorkflowRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const target: WorkflowTarget = { orgId: actor.orgId, workflowId: pathId(ctx, 'id') };
  const workflow = await withTx(getDb(), async (tx) => {
    const head = await lockWorkflowOr404(tx, target);
    assertCanConfigure(actor, head);
    const input = parseOrThrow(workflowUpdateSchema, ctx.body);
    await renameWorkflow(tx, { ...target, name: input.name, nameKey: nameKey(input.name) });
    return workflowOrNotFound(await findWorkflow(tx, target));
  });
  return json(200, { workflow: workflowJson(workflow) });
};

export type WorkflowPurge = {
  /** `deleted`: etapas e workflow apagados. `kept`: apareceu visitante publicado; ficou arquivado. */
  outcome: 'deleted' | 'kept';
  /** Linhas apagadas em cada transação confirmada, na ordem. */
  transactions: number[];
};

/**
 * Passos 2 e 3 da exclusão (ver o cabeçalho), para um workflow já arquivado e sem visitante
 * publicado. Cada lote é um `withTx` próprio e apaga no máximo `batchSize` linhas. Não confere
 * permissão: a rota faz isso antes.
 */
export async function purgeArchivedWorkflow(
  db: Db,
  target: WorkflowTarget,
  options: { batchSize?: number } = {},
): Promise<WorkflowPurge> {
  const limit = checkBatchSize(options.batchSize);
  const transactions: number[] = [];
  /** Repete o lote até um vir incompleto (não sobrou nada neste snapshot). */
  const drain = async (step: (tx: SqlClient) => Promise<number>): Promise<void> => {
    for (;;) {
      const removed = await withTx(db, step);
      transactions.push(removed);
      if (removed < limit) return;
    }
  };

  for (let round = 0; round < PURGE_MAX_ROUNDS; round++) {
    for (const table of VISITOR_CHILD_TABLES) {
      await drain((tx) => deleteHiddenVisitorChildren(tx, { ...target, table, limit }));
    }
    await drain((tx) => deleteChildlessHiddenVisitors(tx, { ...target, limit }));
    await drain((tx) => deleteWorkflowImports(tx, { ...target, limit }));

    const last = await withTx(db, async (tx): Promise<{ kind: 'deleted' | 'kept' | 'again'; rows: number }> => {
      // Outra requisição já terminou a exclusão: nada a fazer.
      if ((await lockWorkflow(tx, target)) === null) return { kind: 'deleted', rows: 0 };
      const left = await countWorkflowVisitors(tx, target);
      if (left.visible > 0) return { kind: 'kept', rows: 0 };
      if (left.hidden > 0) return { kind: 'again', rows: 0 };
      return { kind: 'deleted', rows: await deleteStagesAndWorkflow(tx, target) };
    });
    transactions.push(last.rows);
    if (last.kind !== 'again') return { outcome: last.kind, transactions };
  }
  throw httpError.busy();
}

/** `DELETE /api/workflows/:id` (Gestor). `batchSize` só muda nos testes. */
export function createDeleteWorkflowRoute(options: { batchSize?: number } = {}): RouteHandler {
  const batchSize = checkBatchSize(options.batchSize);
  return async (ctx) => {
    const { actor } = sessionOf(ctx);
    const target: WorkflowTarget = { orgId: actor.orgId, workflowId: pathId(ctx, 'id') };
    const db = getDb();
    const now = new Date(ctx.now);

    // Passo 1: decide e arquiva
    const keep = await withTx(db, async (tx) => {
      const head = await lockWorkflowOr404(tx, target);
      assertCanConfigure(actor, head);
      const hasData =
        (await hasVisibleVisitors(tx, target)) ||
        (await hasRunningImport(tx, target, new Date(ctx.now - RUNNING_IMPORT_MAX_AGE_MS)));
      await archiveWorkflow(tx, target, now);
      return hasData;
    });

    if (!keep) {
      const purge = await purgeArchivedWorkflow(db, target, { batchSize });
      if (purge.outcome === 'deleted') return json(200, { outcome: 'deleted' });
    }
    const workflow = await withTx(db, (tx) => findWorkflow(tx, target));
    // Apagado por outra requisição entre o passo 1 e aqui
    if (workflow === null) return json(200, { outcome: 'deleted' });
    return json(200, { outcome: 'archived', workflow: workflowJson(workflow) });
  };
}

export const deleteWorkflowRoute: RouteHandler = createDeleteWorkflowRoute();
