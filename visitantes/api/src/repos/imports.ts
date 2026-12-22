// SQL da importação de planilha (tarefa 13.5; Req. 12.6–12.14; design, "Importação de planilha" e
// "Limites por transação"): telefones já existentes no workflow, a tabela `imports`, a gravação dos
// visitantes escondidos (`visible = false`) com evento e tags, a publicação e a limpeza das sobras.
//
// Toda consulta filtra `organization_id` (Req. 2.3). As funções com `limit` alteram no máximo
// `limit` linhas; quem chama (routes/imports.ts) abre um `withTx` por lote.
//
// A limpeza filtra sempre `import_id` e `visible = false`: apaga só as linhas escondidas desta
// importação. Visitante publicado nunca sai daqui, e as sobras de outra importação do mesmo workflow
// (que pode estar gravando agora) também não.
import type { SqlClient } from '../db/client.ts';
import type { StageRecord, VisitorChildTable } from './workflows.ts';

export type ImportTarget = { orgId: string; importId: string };

/** Contagem gravada em `imports.skipped` (jsonb). */
export type ImportSkipped = { invalid: number; duplicate: number };

/**
 * Telefones, entre `phones` (só dígitos), que já são de um visitante publicado do workflow. Visitantes
 * com `visible = false` (importação ainda não publicada ou desfeita) não contam: eles não são
 * Visitantes para ninguém (Req. 12.8, 12.14). Usa o índice (workflow_id, phone).
 */
export async function findExistingPhones(
  sql: SqlClient,
  input: { orgId: string; workflowId: string; phones: readonly string[] },
): Promise<Set<string>> {
  if (input.phones.length === 0) return new Set();
  const { rows } = await sql.query<{ phone: string }>(
    `SELECT DISTINCT phone FROM visitors
      WHERE organization_id = $1 AND workflow_id = $2 AND visible = true AND phone = ANY($3::text[])`,
    [input.orgId, input.workflowId, [...input.phones]],
  );
  return new Set(rows.map((r) => r.phone));
}

function checkSkipped(skipped: ImportSkipped): ImportSkipped {
  // `skipped` é jsonb: o código confere antes de gravar (design, "Validação de tipos").
  for (const value of [skipped.invalid, skipped.duplicate]) {
    if (!Number.isInteger(value) || value < 0) throw new Error('imports: contagem de linhas puladas inválida');
  }
  return { invalid: skipped.invalid, duplicate: skipped.duplicate };
}

/** Grava a importação com `status = 'running'` e devolve o id. */
export async function insertImport(
  sql: SqlClient,
  input: {
    orgId: string;
    workflowId: string;
    stageId: string;
    createdBy: string;
    totalRows: number;
    skipped: ImportSkipped;
    now: Date;
  },
): Promise<string> {
  const { rows } = await sql.query<{ id: string }>(
    `INSERT INTO imports (organization_id, workflow_id, stage_id, created_by, status, total_rows, created_count, skipped,
       created_at)
     VALUES ($1, $2, $3, $4, 'running', $5, 0, $6::jsonb, $7)
     RETURNING id`,
    [
      input.orgId,
      input.workflowId,
      input.stageId,
      input.createdBy,
      input.totalRows,
      JSON.stringify(checkSkipped(input.skipped)),
      input.now,
    ],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('imports: INSERT não devolveu linha');
  return id;
}

/** Visitante novo de um lote: os campos da planilha, já limpos por `classifyRows`, e o id gerado pela API. */
export type ImportedVisitor = { id: string; name: string; phone: string; address: string | null };

export type ImportBatchInput = ImportTarget & {
  workflowId: string;
  stage: StageRecord;
  createdBy: string;
  actorName: string;
  responsibleId: string | null;
  /** Lidas com `findTagIdsForTagging` na mesma transação. */
  tagIds: readonly string[];
  /** 'AAAA-MM-DD' */
  firstVisitDate: string;
  now: Date;
  visitors: readonly ImportedVisitor[];
};

/**
 * Grava um lote: os visitantes com `visible = false` e `import_id`, um evento `created` de origem
 * `importacao` para cada um e as tags (cada visitante × cada tag). São 3 comandos `INSERT ... SELECT
 * FROM unnest(...)`, somando `visitors.length * (2 + tagIds.length)` linhas. Devolve esse total.
 */
export async function insertImportBatch(sql: SqlClient, input: ImportBatchInput): Promise<number> {
  if (input.visitors.length === 0) return 0;
  const ids = input.visitors.map((v) => v.id);
  const visitors = await sql.query(
    `INSERT INTO visitors (id, organization_id, workflow_id, stage_id, responsible_id, created_by, full_name, phone,
       address, first_visit_date, stage_entered_at, visible, import_id, created_at, updated_at)
     SELECT r.id, $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, r.full_name, r.phone, r.address, $6::date,
            $7::timestamptz, false, $8::uuid, $7::timestamptz, $7::timestamptz
       FROM unnest($9::uuid[], $10::text[], $11::text[], $12::text[]) AS r(id, full_name, phone, address)`,
    [
      input.orgId,
      input.workflowId,
      input.stage.id,
      input.responsibleId,
      input.createdBy,
      input.firstVisitDate,
      input.now,
      input.importId,
      ids,
      input.visitors.map((v) => v.name),
      input.visitors.map((v) => v.phone),
      input.visitors.map((v) => v.address),
    ],
  );
  const events = await sql.query(
    `INSERT INTO visitor_events (organization_id, visitor_id, type, origin, to_stage_id, to_stage_name, to_position,
       to_kind, actor_id, actor_name, created_at)
     SELECT $1::uuid, v, 'created', 'importacao', $2::uuid, $3::text, $4::int, $5::text, $6::uuid, $7::text,
            $8::timestamptz
       FROM unnest($9::uuid[]) AS v`,
    [
      input.orgId,
      input.stage.id,
      input.stage.name,
      input.stage.position,
      input.stage.kind,
      input.createdBy,
      input.actorName,
      input.now,
      ids,
    ],
  );
  let tags = 0;
  if (input.tagIds.length > 0) {
    const result = await sql.query(
      `INSERT INTO visitor_tags (visitor_id, tag_id, organization_id)
       SELECT v, t, $1::uuid FROM unnest($2::uuid[]) AS v CROSS JOIN unnest($3::uuid[]) AS t`,
      [input.orgId, ids, [...input.tagIds]],
    );
    tags = result.rowCount ?? 0;
  }
  const written = (visitors.rowCount ?? 0) + (events.rowCount ?? 0) + tags;
  const expected = input.visitors.length * (2 + input.tagIds.length);
  // Mesma transação: não acontece. Se acontecer, desfaz o lote inteiro.
  if (written !== expected) throw new Error(`imports: lote gravou ${written} linhas, esperava ${expected}`);
  return written;
}

/** Torna visíveis os visitantes escondidos da importação. Devolve quantos publicou. */
export async function publishImportVisitors(sql: SqlClient, target: ImportTarget): Promise<number> {
  const result = await sql.query(
    'UPDATE visitors SET visible = true WHERE organization_id = $1 AND import_id = $2 AND visible = false',
    [target.orgId, target.importId],
  );
  return result.rowCount ?? 0;
}

/** `running` → `committed`, com o número de visitantes criados. `false` se ela não estava mais `running`. */
export async function markImportCommitted(
  sql: SqlClient,
  target: ImportTarget & { createdCount: number; now: Date },
): Promise<boolean> {
  const result = await sql.query(
    `UPDATE imports SET status = 'committed', created_count = $3, finished_at = $4
      WHERE id = $1 AND organization_id = $2 AND status = 'running'`,
    [target.importId, target.orgId, target.createdCount, target.now],
  );
  return (result.rowCount ?? 0) === 1;
}

/** `running` → `failed`. `false` se ela não estava mais `running` (já publicada ou já marcada). */
export async function markImportFailed(sql: SqlClient, target: ImportTarget & { now: Date }): Promise<boolean> {
  const result = await sql.query(
    `UPDATE imports SET status = 'failed', finished_at = $3
      WHERE id = $1 AND organization_id = $2 AND status = 'running'`,
    [target.importId, target.orgId, target.now],
  );
  return (result.rowCount ?? 0) === 1;
}

/** Ids das importações `running` da organização criadas antes de `before`, das mais antigas para as mais novas. */
export async function listStaleImports(
  sql: SqlClient,
  input: { orgId: string; before: Date; limit: number },
): Promise<string[]> {
  const { rows } = await sql.query<{ id: string }>(
    `SELECT id FROM imports WHERE organization_id = $1 AND status = 'running' AND created_at < $2
      ORDER BY created_at, id LIMIT $3`,
    [input.orgId, input.before, input.limit],
  );
  return rows.map((r) => r.id);
}

const CHILD_KEYS: Record<VisitorChildTable, string> = {
  visitor_tags: 'visitor_id, tag_id',
  notes: 'id',
  visitor_events: 'id',
};

/**
 * Apaga até `limit` linhas de `table` que pertencem aos visitantes escondidos da importação. Devolve
 * quantas apagou. (O mesmo formato de `deleteHiddenVisitorChildren` de repos/workflows.ts, filtrado
 * pela importação em vez do workflow.)
 */
export async function deleteImportChildren(
  sql: SqlClient,
  target: ImportTarget & { table: VisitorChildTable; limit: number },
): Promise<number> {
  const keys = CHILD_KEYS[target.table];
  const qualified = keys
    .split(', ')
    .map((k) => `c.${k}`)
    .join(', ');
  const result = await sql.query(
    `DELETE FROM ${target.table} WHERE (${keys}) IN (
       SELECT ${qualified} FROM ${target.table} c JOIN visitors v ON v.id = c.visitor_id
        WHERE v.organization_id = $1 AND v.import_id = $2 AND v.visible = false
        LIMIT $3)`,
    [target.orgId, target.importId, target.limit],
  );
  return result.rowCount ?? 0;
}

/**
 * Apaga até `limit` visitantes escondidos da importação que já não têm tags, notas nem eventos. Um
 * visitante com filhos fica para depois que os filhos saírem: nada fica órfão.
 */
export async function deleteChildlessImportVisitors(
  sql: SqlClient,
  target: ImportTarget & { limit: number },
): Promise<number> {
  const result = await sql.query(
    `DELETE FROM visitors WHERE id IN (
       SELECT v.id FROM visitors v
        WHERE v.organization_id = $1 AND v.import_id = $2 AND v.visible = false
          AND NOT EXISTS (SELECT 1 FROM visitor_tags t WHERE t.visitor_id = v.id)
          AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.visitor_id = v.id)
          AND NOT EXISTS (SELECT 1 FROM visitor_events e WHERE e.visitor_id = v.id)
        LIMIT $3)`,
    [target.orgId, target.importId, target.limit],
  );
  return result.rowCount ?? 0;
}

/** `true` se ainda há visitante escondido da importação. */
export async function hasImportLeftovers(sql: SqlClient, target: ImportTarget): Promise<boolean> {
  const { rows } = await sql.query(
    'SELECT 1 FROM visitors WHERE organization_id = $1 AND import_id = $2 AND visible = false LIMIT 1',
    [target.orgId, target.importId],
  );
  return rows.length > 0;
}
