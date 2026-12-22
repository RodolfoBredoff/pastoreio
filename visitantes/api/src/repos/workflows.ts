// SQL de `workflows` e `stages`, e das exclusões e movimentações em lote que a configuração do
// workflow faz em `visitors`, `visitor_tags`, `notes`, `visitor_events` e `imports`
// (Req. 5.1–5.12; design, "Data Models" e "Limites por transação"). A movimentação de um visitante
// só (`moveVisitorToStage`, Req. 10.5) usa a mesma gravação da movimentação em lote.
//
// Toda consulta filtra `organization_id` (Req. 2.3). A exceção é `lockWorkflow`, que trava a linha
// só pela chave primária (o mesmo formato de `FOR UPDATE` que repos/login-throttle.ts usa no DSQL) e
// confere a organização no código: workflow de outra organização volta `null`, como inexistente.
//
// `FOR UPDATE` no DSQL põe a linha na checagem de conflito do COMMIT, como se a transação a tivesse
// gravado. As transações que mudam o conjunto ou a ordem das etapas (criar, reordenar, excluir) travam
// o workflow primeiro; duas delas ao mesmo tempo no mesmo workflow fazem a segunda receber 40001, e o
// `withTx` a repete com um snapshot novo. Assim duas etapas criadas juntas não ficam com a mesma
// posição. Não há UNIQUE em (workflow_id, position) no DDL, então a reordenação grava as posições
// novas direto, sem fase intermediária.
//
// Funções com `limit` alteram no máximo `limit` linhas; quem chama abre um `withTx` por lote.
import type { MovementStatus, StageKind } from '@visitantes/shared/types';
import type { SqlClient } from '../db/client.ts';

export type WorkflowTarget = { orgId: string; workflowId: string };
export type StageTarget = WorkflowTarget & { stageId: string };

export type StageRecord = {
  id: string;
  workflowId: string;
  name: string;
  position: number;
  color: string;
  expectedDays: number | null;
  kind: StageKind;
};

export type WorkflowHead = {
  id: string;
  organizationId: string;
  name: string;
  archivedAt: Date | null;
};

export type WorkflowRecord = WorkflowHead & { stages: StageRecord[] };

type StageRow = {
  id: string;
  workflow_id: string;
  name: string;
  position: number;
  color: string;
  expected_days: number | null;
  kind: StageKind;
};

type WorkflowRow = { id: string; organization_id: string; name: string; archived_at: Date | null };

const STAGE_COLUMNS = 'id, workflow_id, name, position, color, expected_days, kind';
const WORKFLOW_COLUMNS = 'id, organization_id, name, archived_at';

function toStage(row: StageRow): StageRecord {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    name: row.name,
    position: row.position,
    color: row.color,
    expectedDays: row.expected_days,
    kind: row.kind,
  };
}

function toWorkflowHead(row: WorkflowRow): WorkflowHead {
  return { id: row.id, organizationId: row.organization_id, name: row.name, archivedAt: row.archived_at };
}

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

/**
 * Workflows da organização com as etapas em ordem de posição. Os ativos vêm antes dos arquivados;
 * dentro de cada grupo, por `name_key` e id.
 */
export async function listWorkflows(sql: SqlClient, orgId: string): Promise<WorkflowRecord[]> {
  const workflows = await sql.query<WorkflowRow>(
    `SELECT ${WORKFLOW_COLUMNS} FROM workflows WHERE organization_id = $1
      ORDER BY (archived_at IS NOT NULL), name_key, id`,
    [orgId],
  );
  const stages = await sql.query<StageRow>(
    `SELECT ${STAGE_COLUMNS} FROM stages WHERE organization_id = $1 ORDER BY workflow_id, position, id`,
    [orgId],
  );
  const byWorkflow = new Map<string, StageRecord[]>();
  for (const row of stages.rows) {
    const list = byWorkflow.get(row.workflow_id) ?? [];
    list.push(toStage(row));
    byWorkflow.set(row.workflow_id, list);
  }
  return workflows.rows.map((row) => ({ ...toWorkflowHead(row), stages: byWorkflow.get(row.id) ?? [] }));
}

/**
 * Trava o workflow (`FOR UPDATE`, ver o cabeçalho) e devolve a linha. `null` se ele não existe ou é
 * de outra organização.
 */
export async function lockWorkflow(sql: SqlClient, target: WorkflowTarget): Promise<WorkflowHead | null> {
  const { rows } = await sql.query<WorkflowRow>(`SELECT ${WORKFLOW_COLUMNS} FROM workflows WHERE id = $1 FOR UPDATE`, [
    target.workflowId,
  ]);
  const row = rows[0];
  if (row === undefined || row.organization_id !== target.orgId) return null;
  return toWorkflowHead(row);
}

/** Workflow com as etapas, sem travar. `null` se não existe ou é de outra organização. */
export async function findWorkflow(sql: SqlClient, target: WorkflowTarget): Promise<WorkflowRecord | null> {
  const { rows } = await sql.query<WorkflowRow>(
    `SELECT ${WORKFLOW_COLUMNS} FROM workflows WHERE id = $1 AND organization_id = $2`,
    [target.workflowId, target.orgId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return { ...toWorkflowHead(row), stages: await listStages(sql, target) };
}

/** Grava um workflow ativo (`unique_slot = 'active'`). 23505 se o nome já é de outro ativo (Req. 5.3). */
export async function insertWorkflow(
  sql: SqlClient,
  input: { orgId: string; name: string; nameKey: string; createdBy: string; now: Date },
): Promise<WorkflowHead> {
  const { rows } = await sql.query<WorkflowRow>(
    `INSERT INTO workflows (organization_id, name, name_key, unique_slot, created_by, created_at)
     VALUES ($1, $2, $3, 'active', $4, $5) RETURNING ${WORKFLOW_COLUMNS}`,
    [input.orgId, input.name, input.nameKey, input.createdBy, input.now],
  );
  const row = rows[0];
  if (row === undefined) throw new Error('workflows: INSERT não devolveu linha');
  return toWorkflowHead(row);
}

/** Troca nome e `name_key`. O `unique_slot` fica como está (23505 só entre os ativos). */
export async function renameWorkflow(
  sql: SqlClient,
  input: WorkflowTarget & { name: string; nameKey: string },
): Promise<void> {
  await sql.query('UPDATE workflows SET name = $3, name_key = $4 WHERE id = $1 AND organization_id = $2', [
    input.workflowId,
    input.orgId,
    input.name,
    input.nameKey,
  ]);
}

/**
 * Arquiva: `archived_at` (mantém a data de um arquivamento anterior) e `unique_slot` com o próprio
 * id, o que libera o nome para um workflow ativo (Req. 5.3, 5.12).
 */
export async function archiveWorkflow(sql: SqlClient, target: WorkflowTarget, now: Date): Promise<void> {
  await sql.query(
    `UPDATE workflows SET archived_at = COALESCE(archived_at, $3), unique_slot = id::text
      WHERE id = $1 AND organization_id = $2`,
    [target.workflowId, target.orgId, now],
  );
}

/** `true` se o workflow tem algum visitante publicado (`visible = true`). */
export async function hasVisibleVisitors(sql: SqlClient, target: WorkflowTarget): Promise<boolean> {
  const { rows } = await sql.query(
    'SELECT 1 FROM visitors WHERE organization_id = $1 AND workflow_id = $2 AND visible = true LIMIT 1',
    [target.orgId, target.workflowId],
  );
  return rows.length > 0;
}

/** `true` se há importação `running` neste workflow criada depois de `since`. */
export async function hasRunningImport(sql: SqlClient, target: WorkflowTarget, since: Date): Promise<boolean> {
  const { rows } = await sql.query(
    `SELECT 1 FROM imports WHERE organization_id = $1 AND workflow_id = $2 AND status = 'running' AND created_at > $3
      LIMIT 1`,
    [target.orgId, target.workflowId, since],
  );
  return rows.length > 0;
}

/** Tabelas filhas de `visitors`, na ordem em que a exclusão do workflow as esvazia. */
export const VISITOR_CHILD_TABLES = ['visitor_tags', 'notes', 'visitor_events'] as const;
export type VisitorChildTable = (typeof VISITOR_CHILD_TABLES)[number];

const CHILD_KEYS: Record<VisitorChildTable, string> = {
  visitor_tags: 'visitor_id, tag_id',
  notes: 'id',
  visitor_events: 'id',
};

/**
 * Apaga até `limit` linhas de `table` que pertencem a visitantes não publicados (`visible = false`)
 * do workflow. Devolve quantas apagou.
 */
export async function deleteHiddenVisitorChildren(
  sql: SqlClient,
  target: WorkflowTarget & { table: VisitorChildTable; limit: number },
): Promise<number> {
  const keys = CHILD_KEYS[target.table];
  const qualified = keys
    .split(', ')
    .map((k) => `c.${k}`)
    .join(', ');
  const result = await sql.query(
    `DELETE FROM ${target.table} WHERE (${keys}) IN (
       SELECT ${qualified} FROM ${target.table} c JOIN visitors v ON v.id = c.visitor_id
        WHERE v.organization_id = $1 AND v.workflow_id = $2 AND v.visible = false
        LIMIT $3)`,
    [target.orgId, target.workflowId, target.limit],
  );
  return result.rowCount ?? 0;
}

/**
 * Apaga até `limit` visitantes não publicados do workflow que já não têm tags, notas nem eventos.
 * Um visitante com filhos fica para a próxima volta, depois que os filhos saírem: nada fica órfão.
 */
export async function deleteChildlessHiddenVisitors(
  sql: SqlClient,
  target: WorkflowTarget & { limit: number },
): Promise<number> {
  const result = await sql.query(
    `DELETE FROM visitors WHERE id IN (
       SELECT v.id FROM visitors v
        WHERE v.organization_id = $1 AND v.workflow_id = $2 AND v.visible = false
          AND NOT EXISTS (SELECT 1 FROM visitor_tags t WHERE t.visitor_id = v.id)
          AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.visitor_id = v.id)
          AND NOT EXISTS (SELECT 1 FROM visitor_events e WHERE e.visitor_id = v.id)
        LIMIT $3)`,
    [target.orgId, target.workflowId, target.limit],
  );
  return result.rowCount ?? 0;
}

/** Apaga até `limit` registros de `imports` do workflow. */
export async function deleteWorkflowImports(sql: SqlClient, target: WorkflowTarget & { limit: number }): Promise<number> {
  const result = await sql.query(
    `DELETE FROM imports WHERE id IN (
       SELECT id FROM imports WHERE organization_id = $1 AND workflow_id = $2 LIMIT $3)`,
    [target.orgId, target.workflowId, target.limit],
  );
  return result.rowCount ?? 0;
}

/** Visitantes do workflow (publicados ou não). */
export async function countWorkflowVisitors(
  sql: SqlClient,
  target: WorkflowTarget,
): Promise<{ visible: number; hidden: number }> {
  const { rows } = await sql.query<{ visible: number; hidden: number }>(
    `SELECT count(*) FILTER (WHERE visible)::int AS visible, count(*) FILTER (WHERE NOT visible)::int AS hidden
       FROM visitors WHERE organization_id = $1 AND workflow_id = $2`,
    [target.orgId, target.workflowId],
  );
  return rows[0] ?? { visible: 0, hidden: 0 };
}

/**
 * Apaga as etapas e o workflow. Só depois de conferir, na mesma transação, que não sobrou visitante
 * (a chave estrangeira de `visitors.stage_id` recusaria). Devolve o número de linhas apagadas.
 */
export async function deleteStagesAndWorkflow(sql: SqlClient, target: WorkflowTarget): Promise<number> {
  const stages = await sql.query('DELETE FROM stages WHERE organization_id = $1 AND workflow_id = $2', [
    target.orgId,
    target.workflowId,
  ]);
  const workflow = await sql.query('DELETE FROM workflows WHERE id = $1 AND organization_id = $2', [
    target.workflowId,
    target.orgId,
  ]);
  return (stages.rowCount ?? 0) + (workflow.rowCount ?? 0);
}

// ---------------------------------------------------------------------------
// Etapas
// ---------------------------------------------------------------------------

/** Etapas do workflow em ordem de posição (e id, para desempate). */
export async function listStages(sql: SqlClient, target: WorkflowTarget): Promise<StageRecord[]> {
  const { rows } = await sql.query<StageRow>(
    `SELECT ${STAGE_COLUMNS} FROM stages WHERE organization_id = $1 AND workflow_id = $2 ORDER BY position, id`,
    [target.orgId, target.workflowId],
  );
  return rows.map(toStage);
}

/** Etapa do workflow, ou `null` se não existe, é de outro workflow ou de outra organização. */
export async function findStage(sql: SqlClient, target: StageTarget): Promise<StageRecord | null> {
  const { rows } = await sql.query<StageRow>(
    `SELECT ${STAGE_COLUMNS} FROM stages WHERE id = $1 AND organization_id = $2 AND workflow_id = $3`,
    [target.stageId, target.orgId, target.workflowId],
  );
  const row = rows[0];
  return row === undefined ? null : toStage(row);
}

/**
 * Etapa lida com `FOR KEY SHARE`, só pela chave primária (o formato de `lockWorkflow`), com
 * organização e workflow conferidos no código. `null` como em `findStage`. No DSQL, quem a ler
 * assim recebe 40001 no COMMIT se outra transação apagou a etapa (ou mudou `name_key`, coluna da
 * UNIQUE) e confirmou antes: usado no destino do `POST /api/visitors/:id/move` (routes/move.ts).
 */
export async function findStageForKeyShare(sql: SqlClient, target: StageTarget): Promise<StageRecord | null> {
  const { rows } = await sql.query<StageRow & { organization_id: string }>(
    `SELECT ${STAGE_COLUMNS}, organization_id FROM stages WHERE id = $1 FOR KEY SHARE`,
    [target.stageId],
  );
  const row = rows[0];
  if (row === undefined || row.organization_id !== target.orgId || row.workflow_id !== target.workflowId) return null;
  return toStage(row);
}

export type StageFields = {
  name: string;
  nameKey: string;
  color: string;
  expectedDays: number | null;
  kind: StageKind;
};

/** Grava a etapa na posição dada. 23505 se o nome repete outro do workflow (Req. 5.6). */
export async function insertStage(
  sql: SqlClient,
  input: WorkflowTarget & StageFields & { position: number; now: Date },
): Promise<StageRecord> {
  const { rows } = await sql.query<StageRow>(
    `INSERT INTO stages (organization_id, workflow_id, name, name_key, position, color, expected_days, kind, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${STAGE_COLUMNS}`,
    [
      input.orgId,
      input.workflowId,
      input.name,
      input.nameKey,
      input.position,
      input.color,
      input.expectedDays,
      input.kind,
      input.now,
    ],
  );
  const row = rows[0];
  if (row === undefined) throw new Error('stages: INSERT não devolveu linha');
  return toStage(row);
}

/** Altera só os campos enviados. Devolve a etapa, ou `null` se ela não existe mais. */
export async function updateStage(
  sql: SqlClient,
  input: StageTarget & { changes: Partial<StageFields> },
): Promise<StageRecord | null> {
  const sets: string[] = [];
  const params: unknown[] = [input.stageId, input.orgId, input.workflowId];
  const set = (column: string, value: unknown) => {
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  };
  const { changes } = input;
  if (changes.name !== undefined && changes.nameKey !== undefined) {
    set('name', changes.name);
    set('name_key', changes.nameKey);
  }
  if (changes.color !== undefined) set('color', changes.color);
  if (changes.expectedDays !== undefined) set('expected_days', changes.expectedDays);
  if (changes.kind !== undefined) set('kind', changes.kind);
  if (sets.length === 0) return findStage(sql, input);
  const { rows } = await sql.query<StageRow>(
    `UPDATE stages SET ${sets.join(', ')} WHERE id = $1 AND organization_id = $2 AND workflow_id = $3
     RETURNING ${STAGE_COLUMNS}`,
    params,
  );
  const row = rows[0];
  return row === undefined ? null : toStage(row);
}

/**
 * Grava a posição de cada etapa pelo índice em `orderedIds` (0..n-1), só nas que mudam. `orderedIds`
 * deve ter todas as etapas do workflow (`validateOrder` ou `listStages`). Devolve as linhas alteradas.
 */
export async function writeStagePositions(
  sql: SqlClient,
  target: WorkflowTarget & { current: readonly StageRecord[]; orderedIds: readonly string[] },
): Promise<number> {
  const before = new Map(target.current.map((s) => [s.id, s.position]));
  let changed = 0;
  for (const [position, id] of target.orderedIds.entries()) {
    if (before.get(id) === position) continue;
    const result = await sql.query(
      'UPDATE stages SET position = $4 WHERE id = $1 AND organization_id = $2 AND workflow_id = $3',
      [id, target.orgId, target.workflowId, position],
    );
    changed += result.rowCount ?? 0;
  }
  return changed;
}

/** Visitantes na etapa (publicados ou não: todos impedem a exclusão pela chave estrangeira). */
export async function countStageVisitors(sql: SqlClient, target: StageTarget): Promise<number> {
  const { rows } = await sql.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM visitors WHERE organization_id = $1 AND workflow_id = $2 AND stage_id = $3',
    [target.orgId, target.workflowId, target.stageId],
  );
  return rows[0]?.n ?? 0;
}

/** Uma Movimentação: as duas etapas (do mesmo workflow), o status e o ator. Origem sempre `manual`. */
export type MoveSpec = {
  orgId: string;
  from: StageRecord;
  to: StageRecord;
  status: MovementStatus;
  actorId: string;
  actorName: string;
  now: Date;
};

export type MoveBatchInput = WorkflowTarget &
  MoveSpec & {
    /** Visitantes neste lote. Cada um altera 2 linhas: o evento e o visitante. */
    limit: number;
  };

/** Quem se move: um lote dos visitantes da etapa de origem, ou um visitante só. */
type MoveSelection = { workflowId: string; limit: number } | { visitorId: string };

/**
 * Única gravação de Movimentação da API, usada pela exclusão de etapa com destino (Req. 5.10) e pelo
 * `POST /api/visitors/:id/move` (Req. 10.5): as duas gravam linhas iguais.
 *
 * Para cada visitante selecionado que está em `from`, grava um evento `moved` com nomes e posições
 * das etapas, `to_kind`, `movement_status`, `from_stage_entered_at` (o `stage_entered_at` que o
 * visitante tinha, lido na mesma consulta) e o ator; depois troca a etapa e zera a data de entrada
 * (`stage_entered_at = updated_at = now`). Devolve os ids movidos.
 */
async function moveVisitorsFrom(sql: SqlClient, spec: MoveSpec, selection: MoveSelection): Promise<string[]> {
  const [filter, value, limit] =
    'visitorId' in selection
      ? ['v.id = $13', selection.visitorId, 1]
      : ['v.workflow_id = $13', selection.workflowId, selection.limit];
  const events = await sql.query<{ visitor_id: string }>(
    `INSERT INTO visitor_events (organization_id, visitor_id, type, origin, from_stage_id, to_stage_id,
        from_stage_name, to_stage_name, from_position, to_position, to_kind, movement_status,
        from_stage_entered_at, actor_id, actor_name, created_at)
     SELECT v.organization_id, v.id, 'moved', 'manual', v.stage_id, $3::uuid,
        $4::text, $5::text, $6::int, $7::int, $8::text, $9::text,
        v.stage_entered_at, $10::uuid, $11::text, $12::timestamptz
       FROM visitors v
      WHERE v.organization_id = $1 AND v.stage_id = $2 AND ${filter}
      ORDER BY v.id
      LIMIT $14
     RETURNING visitor_id`,
    [
      spec.orgId,
      spec.from.id,
      spec.to.id,
      spec.from.name,
      spec.to.name,
      spec.from.position,
      spec.to.position,
      spec.to.kind,
      spec.status,
      spec.actorId,
      spec.actorName,
      spec.now,
      value,
      limit,
    ],
  );
  const ids = events.rows.map((r) => r.visitor_id);
  if (ids.length === 0) return ids;
  const moved = await sql.query(
    `UPDATE visitors SET stage_id = $4, stage_entered_at = $5, updated_at = $5
      WHERE organization_id = $1 AND stage_id = $2 AND id = ANY($3::uuid[])`,
    [spec.orgId, spec.from.id, ids, spec.to.id, spec.now],
  );
  if ((moved.rowCount ?? 0) !== ids.length) {
    // Mesma transação e mesmo snapshot: não acontece. Se acontecer, desfaz o lote todo.
    throw new Error(`stages: ${ids.length} eventos e ${moved.rowCount ?? 0} visitantes movidos no mesmo lote`);
  }
  return ids;
}

/** Move até `limit` visitantes de `from` para `to`, com um evento cada (`moveVisitorsFrom`). Devolve quantos moveu. */
export async function moveStageVisitorsBatch(sql: SqlClient, input: MoveBatchInput): Promise<number> {
  return (await moveVisitorsFrom(sql, input, { workflowId: input.workflowId, limit: input.limit })).length;
}

/**
 * Move um visitante de `from` para `to`, com o evento (`moveVisitorsFrom`). `false` se ele não está
 * mais em `from` nesta transação. Quem chama já conferiu permissão, workflow e que as etapas diferem.
 */
export async function moveVisitorToStage(sql: SqlClient, input: MoveSpec & { visitorId: string }): Promise<boolean> {
  if (input.from.workflowId !== input.to.workflowId) throw new Error('stages: movimentação entre workflows');
  if (input.from.id === input.to.id) throw new Error('stages: movimentação para a mesma etapa');
  return (await moveVisitorsFrom(sql, input, { visitorId: input.visitorId })).length === 1;
}

/** Apaga a etapa. `false` se ela não existe mais. */
export async function deleteStageRow(sql: SqlClient, target: StageTarget): Promise<boolean> {
  const result = await sql.query('DELETE FROM stages WHERE id = $1 AND organization_id = $2 AND workflow_id = $3', [
    target.stageId,
    target.orgId,
    target.workflowId,
  ]);
  return (result.rowCount ?? 0) > 0;
}
