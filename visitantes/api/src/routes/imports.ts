// Importação de planilha (tarefa 13.5; Req. 12.5–12.15; design, "Importação de planilha", "Endpoints",
// "Error Handling" e "Limites por transação"). O portal lê o arquivo, mapeia as colunas e manda só
// as linhas (nome, telefone e endereço como texto). As duas rotas são só do Gestor.
//
// `POST /api/imports/preview` `{ workflow_id, rows: RawRow[] }` → 200
//   `{ rows: ClassifiedRow[], counts: { total, valid, invalid, duplicate } }`
//   `ClassifiedRow` (shared/import/types.ts) é `{ index, name, phone, address, status, reason }`: os
//   valores já limpos, `status` 'valid' | 'invalid' | 'duplicate' e `reason` em português (null na
//   válida). Nada é gravado (Req. 12.6).
// `POST /api/imports` `{ workflow_id, stage_id?, responsible_id?, tag_ids?, include_duplicates?,
//   rows: RawRow[] }` → 201 `{ import_id, total, created, skipped: { invalid, duplicate } }`, sempre
//   com `created + skipped.invalid + skipped.duplicate = total` (Req. 12.12). Sem `stage_id`, a
//   primeira etapa; `include_duplicates` padrão `false`; `tag_ids` padrão `[]`, até
//   `IMPORT_LIMITS.maxTags` (5): a sexta dá 422 "Escolha no máximo 5 tags por importação" com
//   `field: 'tag_ids'`, no esquema (ver "Tempo", abaixo).
//
// Ordem das checagens, nas duas rotas: Acolhedor → 403 (Req. 12.15), antes de ler o corpo; corpo
// acima de `IMPORT_LIMITS.maxBytes` em UTF-8 → 422 "Limite: 5 MB e 2.000 linhas"; esquema (mais de
// 2.000 linhas dá a mesma mensagem; nenhuma linha, 422); workflow inexistente ou de outra organização
// → 404; arquivado → 422 "Este workflow está arquivado" (Req. 5.12); sem etapas → 422. Só na
// confirmação: `stage_id` de outro workflow → 422 "Etapa inválida"; Responsável que não é usuário
// ativo da organização → 422; tag de outra organização ou inexistente → 422.
//
// Duplicados (Req. 12.8): os telefones já existentes são os dos visitantes publicados
// (`visible = true`) do workflow de destino. Linhas escondidas de outra importação não contam: elas não
// são Visitantes, e uma importação que caiu não pode marcar a repetição dela como duplicada. A
// confirmação classifica de novo no servidor, com os telefones do banco naquele momento; a prévia é só
// informativa.
//
// Confirmação, em transações separadas:
//  1. Limpeza das importações paradas da organização (`cleanupStaleImports`, abaixo).
//  2. Workflow (`FOR KEY SHARE`), etapas, Responsável e tags conferidos; classificação e
//     `selectForImport`; grava `imports` com `status = 'running'`, `total_rows` e `skipped`.
//  3. Lotes de `importBatchSize(nTags)` = floor(2.900 / (2 + nTags)) visitantes, um `withTx` cada:
//     cada visitante grava 1 linha em `visitors` (`visible = false`, `import_id`), 1 evento `created`
//     com origem `importacao` (Req. 12.13) e nTags linhas em `visitor_tags`, no máximo 2.900 linhas
//     por transação (o DSQL recusa acima de 3.000). Cada lote lê de novo o workflow, o Responsável e as
//     tags com `FOR KEY SHARE` (repos/visitors.ts e `findTagIdsForTagging`): arquivar ou excluir o
//     workflow, remover o usuário ou excluir a tag no meio faz o lote falhar (ou o `withTx` repetir e
//     ver o estado novo), e a importação é desfeita.
//  4. Publicação numa transação só: lê o workflow (`FOR KEY SHARE`, ainda ativo), `UPDATE visitors SET
//     visible = true WHERE import_id = ...` (até 2.000 linhas) e `imports.status = 'committed'` com
//     `created_count`: no máximo 2.001 linhas. O DDL só aceita 'running', 'committed' e 'failed'.
//  Bytes por lote (limite de 10 MiB do DSQL): o maior lote é o sem tags, 1.450 visitantes. Cada um tem
//  no máximo 255 caracteres de nome, 13 de telefone e 300 de endereço (até 4 bytes por caractere em
//  UTF-8: 2.233 bytes), e o evento leva o nome da etapa (60) e o do ator (120), até 720 bytes. Com
//  ids e datas (cerca de 260 bytes pelos dois), o pior caso é 1.450 × 3.213 ≈ 4,4 MiB por lote; com
//  tags há menos visitantes por lote. A publicação regrava até 2.000 visitantes desse tamanho
//  (2.000 × 2.374 ≈ 4,5 MiB). Os dois ficam abaixo dos 10 MiB.
//
// Falha em qualquer lote ou na publicação (`discardImport`): apaga em lotes, cada um no seu `withTx`,
// os filhos (`visitor_tags`, `notes`, `visitor_events`) dos visitantes escondidos desta importação e
// depois esses visitantes; por fim, numa transação que confere que não sobrou nada, marca
// `status = 'failed'` e `finished_at`. Todo passo só apaga linhas com este `import_id` e
// `visible = false`, então repetir é seguro. Depois responde o erro original pela tabela de errors.ts
// (422 se o workflow foi arquivado no meio, 503 em conflito que sobrou, 500 nos outros). O DDL não tem
// coluna para a mensagem do erro: ela vai só para o log (`errorSummary`, sem dados pessoais).
// Se a limpeza também falhar, ou a Lambda parar no meio (29 s), a importação fica `running`.
//
// Importações paradas (`cleanupStaleImports`): no início de cada `POST /api/imports`, antes de gravar
// a nova, a API procura até `STALE_IMPORTS_PER_REQUEST` importações `running` da mesma organização com
// mais de 15 min (`RUNNING_IMPORT_MAX_AGE_MS`, o mesmo prazo da exclusão de workflow) e roda
// `discardImport` nelas, gastando no máximo `STALE_CLEANUP_BUDGET_MS`: o que sobrar fica para a
// próxima importação. Nenhuma importação de verdade dura 15 min (a Lambda para em 29 s). A prévia não
// grava nada e não limpa. Enquanto isso, as sobras não aparecem em lugar nenhum (toda leitura filtra
// `visible = true`), e a exclusão do workflow também as apaga (routes/workflows.ts).
//
// Concorrência: duas importações no mesmo workflow ao mesmo tempo não se veem (cada uma só conta os
// visitantes publicados), então podem criar o mesmo telefone duas vezes. O design não serializa as
// importações e o telefone não é único no banco (o Gestor pode até escolher incluir duplicados); o
// portal desabilita o botão de confirmar enquanto a requisição anda.
//
// Tempo: a Lambda tem 29 s e o DSQL levou cerca de 2 s num lote de 2.900 linhas (tarefa 2.2). Com
// 2.000 linhas são 2 lotes sem tags, 3 com 1 tag, 4 com 3 e 5 com 5 (cerca de 10 s). Por isso o
// esquema aceita no máximo 5 tags por importação (`IMPORT_LIMITS.maxTags`): com 50, o limite do
// visitante, os lotes teriam 55 visitantes e seriam 37, e a importação passaria do tempo. Se mesmo
// assim a Lambda parar, nada fica visível (a publicação não confirmou) e a limpeza das paradas apaga
// as sobras depois.
import { randomUUID } from 'node:crypto';
import { todayInSaoPaulo } from '@visitantes/shared/dates';
import { classifyRows } from '@visitantes/shared/import/classify';
import { IMPORT_LIMIT_MESSAGE, IMPORT_LIMITS, jsonByteLength } from '@visitantes/shared/import/limits';
import { selectForImport } from '@visitantes/shared/import/select';
import type { ClassifiedRow, ImportSummary, RawRow } from '@visitantes/shared/import/types';
import { isValidPhone, normalizePhone } from '@visitantes/shared/phone';
import { authorize, resolveResponsible, type Actor } from '@visitantes/shared/policy';
import { importPreviewSchema, importRunSchema } from '@visitantes/shared/validation';
import { getDb, type Db, type SqlClient } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { assertAllowed, ERROR_MESSAGES, httpError, parseOrThrow } from '../errors.ts';
import { json } from '../http.ts';
import { errorSummary, type Logger } from '../log.ts';
import {
  deleteChildlessImportVisitors,
  deleteImportChildren,
  findExistingPhones,
  hasImportLeftovers,
  insertImport,
  insertImportBatch,
  listStaleImports,
  markImportCommitted,
  markImportFailed,
  publishImportVisitors,
  type ImportedVisitor,
  type ImportTarget,
} from '../repos/imports.ts';
import { findTagIdsForTagging } from '../repos/tags.ts';
import { readActiveUserForAssignment, readWorkflowForVisitorWrite } from '../repos/visitors.ts';
import { findWorkflow, listStages, VISITOR_CHILD_TABLES, type StageRecord } from '../repos/workflows.ts';
import type { RouteHandler } from '../router.ts';
import { RUNNING_IMPORT_MAX_AGE_MS, sessionOf } from './workflows.ts';

/** Linhas alteradas por transação: abaixo das 3.000 do DSQL (design, "Limites por transação"). */
export const IMPORT_TX_ROWS = 2_900;
/** Importações paradas limpas no início de cada confirmação, no máximo. */
export const STALE_IMPORTS_PER_REQUEST = 3;
/** Tempo máximo gasto na limpeza das paradas antes de começar a importação nova. */
export const STALE_CLEANUP_BUDGET_MS = 5_000;
/** Voltas de `discardImport` (filhos, visitantes, conferência) antes de desistir. */
export const DISCARD_MAX_ROUNDS = 3;

/** Linhas por transação: inteiro de 2 a `IMPORT_TX_ROWS`. Valores menores só nos testes. */
function checkRowsPerTx(maxRowsPerTx: number = IMPORT_TX_ROWS): number {
  if (!Number.isInteger(maxRowsPerTx) || maxRowsPerTx < 2 || maxRowsPerTx > IMPORT_TX_ROWS) {
    throw new RangeError(`maxRowsPerTx deve ser um inteiro de 2 a ${IMPORT_TX_ROWS}`);
  }
  return maxRowsPerTx;
}

/**
 * Visitantes por lote: cada um grava 2 + `tagCount` linhas (visitante, evento e uma por tag), então
 * floor(`maxRowsPerTx` / (2 + `tagCount`)). Com 2.900: 1.450 sem tags, 966 com 1, 580 com 3 e 414
 * com 5 (o máximo do esquema, `IMPORT_LIMITS.maxTags`).
 */
export function importBatchSize(tagCount: number, maxRowsPerTx: number = IMPORT_TX_ROWS): number {
  const size = Math.floor(checkRowsPerTx(maxRowsPerTx) / (2 + tagCount));
  if (!Number.isInteger(tagCount) || tagCount < 0 || size < 1) {
    throw new RangeError(`importBatchSize: ${tagCount} tags não cabem em ${maxRowsPerTx} linhas por transação`);
  }
  return size;
}

function assertCanImport(actor: Actor): void {
  assertAllowed(authorize(actor, 'import.run', { orgId: actor.orgId }));
}

/** Corpo acima do limite: 422 antes de validar as linhas uma a uma. */
function assertBodySize(body: unknown): void {
  if (jsonByteLength(body) > IMPORT_LIMITS.maxBytes) throw httpError.validation(IMPORT_LIMIT_MESSAGE, 'rows');
}

function assertOpenWorkflow<W extends { archivedAt: Date | null }>(workflow: W | null): asserts workflow is W {
  if (workflow === null) throw httpError.notFound();
  if (workflow.archivedAt !== null) throw httpError.validation(ERROR_MESSAGES.workflowArchived);
}

/** Workflow da organização, lido com `FOR KEY SHARE` e ainda ativo; senão 404 ou 422. */
async function readOpenWorkflowForWrite(tx: SqlClient, orgId: string, workflowId: string): Promise<void> {
  assertOpenWorkflow(await readWorkflowForVisitorWrite(tx, { orgId, workflowId }));
}

/** Responsável (usuário `active` da organização) e tags, lidos com `FOR KEY SHARE`; senão 422. */
async function assertReferences(
  tx: SqlClient,
  input: { orgId: string; responsibleId: string | null; tagIds: readonly string[] },
): Promise<void> {
  if (input.responsibleId !== null) {
    const user = await readActiveUserForAssignment(tx, { orgId: input.orgId, userId: input.responsibleId });
    if (user === null) throw httpError.validation(ERROR_MESSAGES.invalidResponsible, 'responsible_id');
  }
  const found = new Set(await findTagIdsForTagging(tx, { orgId: input.orgId, tagIds: input.tagIds }));
  if (input.tagIds.some((id) => !found.has(id))) throw httpError.validation(ERROR_MESSAGES.invalidTag, 'tag_ids');
}

/** Classifica as linhas com os telefones já publicados no workflow (ver o cabeçalho). */
async function classifyAgainstWorkflow(
  tx: SqlClient,
  input: { orgId: string; workflowId: string; rows: readonly RawRow[] },
): Promise<ClassifiedRow[]> {
  const phones = new Set<string>();
  for (const row of input.rows) {
    const phone = normalizePhone(row.phone);
    if (isValidPhone(phone)) phones.add(phone);
  }
  const existing = await findExistingPhones(tx, { orgId: input.orgId, workflowId: input.workflowId, phones: [...phones] });
  return classifyRows(input.rows, existing);
}

export type PreviewCounts = { total: number; valid: number; invalid: number; duplicate: number };

export function previewCounts(rows: readonly ClassifiedRow[]): PreviewCounts {
  const counts: PreviewCounts = { total: rows.length, valid: 0, invalid: 0, duplicate: 0 };
  for (const row of rows) counts[row.status] += 1;
  return counts;
}

// ---------------------------------------------------------------------------
// Desfazer (falha e importações paradas)
// ---------------------------------------------------------------------------

export type DiscardOptions = {
  maxRowsPerTx?: number;
  /** Conferido entre as transações: `true` para parar (a importação continua `running`). */
  shouldStop?: () => boolean;
};

/**
 * Apaga as linhas escondidas da importação em lotes e marca `failed` (ver o cabeçalho). Devolve
 * `'failed'` quando terminou (ou a importação já não estava `running`) e `'paused'` se `shouldStop`
 * mandou parar antes. Não confere permissão.
 */
export async function discardImport(db: Db, target: ImportTarget, options: DiscardOptions = {}): Promise<'failed' | 'paused'> {
  const limit = checkRowsPerTx(options.maxRowsPerTx);
  const stop = options.shouldStop ?? (() => false);
  /** Repete o lote até um vir incompleto. `false` se mandaram parar. */
  const drain = async (step: (tx: SqlClient) => Promise<number>): Promise<boolean> => {
    for (;;) {
      if (stop()) return false;
      if ((await withTx(db, step)) < limit) return true;
    }
  };

  for (let round = 0; round < DISCARD_MAX_ROUNDS; round++) {
    for (const table of VISITOR_CHILD_TABLES) {
      if (!(await drain((tx) => deleteImportChildren(tx, { ...target, table, limit })))) return 'paused';
    }
    if (!(await drain((tx) => deleteChildlessImportVisitors(tx, { ...target, limit })))) return 'paused';
    const done = await withTx(db, async (tx) => {
      if (await hasImportLeftovers(tx, target)) return false;
      await markImportFailed(tx, { ...target, now: new Date() });
      return true;
    });
    if (done) return 'failed';
  }
  throw new Error('imports: as sobras da importação não saíram');
}

/**
 * Limpa as importações `running` da organização criadas há mais de 15 min (ver o cabeçalho). Não
 * lança: um erro aqui vai para o log e a importação nova segue. Devolve quantas terminou de limpar.
 */
export async function cleanupStaleImports(
  db: Db,
  input: { orgId: string; now: Date; maxRowsPerTx?: number; budgetMs?: number; log?: Logger },
): Promise<number> {
  const startedAt = Date.now();
  const budgetMs = input.budgetMs ?? STALE_CLEANUP_BUDGET_MS;
  const shouldStop = () => Date.now() - startedAt > budgetMs;
  const before = new Date(input.now.getTime() - RUNNING_IMPORT_MAX_AGE_MS);
  let cleaned = 0;
  try {
    const ids = await withTx(db, (tx) =>
      listStaleImports(tx, { orgId: input.orgId, before, limit: STALE_IMPORTS_PER_REQUEST }),
    );
    for (const importId of ids) {
      const target = { orgId: input.orgId, importId };
      const outcome = await discardImport(db, target, { maxRowsPerTx: input.maxRowsPerTx, shouldStop });
      if (outcome === 'paused') break;
      cleaned += 1;
    }
  } catch (error) {
    input.log?.warn('importação: limpeza das importações paradas falhou', { error: errorSummary(error) });
  }
  return cleaned;
}

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------

/** `POST /api/imports/preview` (Gestor): classificação das linhas, sem gravar. */
export const previewImportRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  assertCanImport(actor);
  assertBodySize(ctx.body);
  const input = parseOrThrow(importPreviewSchema, ctx.body);
  const orgId = actor.orgId;
  const rows = await withTx(getDb(), async (tx) => {
    const workflow = await findWorkflow(tx, { orgId, workflowId: input.workflow_id });
    assertOpenWorkflow(workflow);
    if (workflow.stages.length === 0) throw httpError.validation(ERROR_MESSAGES.workflowWithoutStages);
    return classifyAgainstWorkflow(tx, { orgId, workflowId: input.workflow_id, rows: input.rows });
  });
  return json(200, { rows, counts: previewCounts(rows) });
};

export type ImportResultJson = ImportSummary & { import_id: string };

/** `POST /api/imports` (Gestor). `maxRowsPerTx` só muda nos testes. */
export function createRunImportRoute(options: { maxRowsPerTx?: number } = {}): RouteHandler {
  const maxRowsPerTx = checkRowsPerTx(options.maxRowsPerTx);
  return async (ctx) => {
    const session = sessionOf(ctx);
    const { actor } = session;
    assertCanImport(actor);
    assertBodySize(ctx.body);
    const input = parseOrThrow(importRunSchema, ctx.body);
    const orgId = actor.orgId;
    const workflowId = input.workflow_id;
    const responsibleId = resolveResponsible(actor, input.responsible_id);
    const tagIds = input.tag_ids;
    const batchSize = importBatchSize(tagIds.length, maxRowsPerTx);
    const now = new Date(ctx.now);
    const db = getDb();

    // 1. Importações paradas da organização
    await cleanupStaleImports(db, { orgId, now, maxRowsPerTx, log: ctx.log });

    // 2. Conferência, classificação e registro `running`
    const plan = await withTx(db, async (tx) => {
      await readOpenWorkflowForWrite(tx, orgId, workflowId);
      const stages = await listStages(tx, { orgId, workflowId });
      if (stages.length === 0) throw httpError.validation(ERROR_MESSAGES.workflowWithoutStages);
      const stage: StageRecord | undefined =
        input.stage_id === undefined ? stages[0] : stages.find((s) => s.id === input.stage_id);
      if (stage === undefined) throw httpError.validation(ERROR_MESSAGES.invalidStage, 'stage_id');
      await assertReferences(tx, { orgId, responsibleId, tagIds });
      const classified = await classifyAgainstWorkflow(tx, { orgId, workflowId, rows: input.rows });
      const { toCreate, summary } = selectForImport(classified, input.include_duplicates);
      const importId = await insertImport(tx, {
        orgId,
        workflowId,
        stageId: stage.id,
        createdBy: actor.userId,
        totalRows: summary.total,
        skipped: summary.skipped,
        now,
      });
      return { importId, stage, toCreate, summary };
    });

    const target: ImportTarget = { orgId, importId: plan.importId };
    const visitors: ImportedVisitor[] = plan.toCreate.map((row) => ({
      id: randomUUID(),
      name: row.name,
      phone: row.phone,
      address: row.address,
    }));
    const firstVisitDate = todayInSaoPaulo(now);

    try {
      // 3. Lotes escondidos
      for (let start = 0; start < visitors.length; start += batchSize) {
        const chunk = visitors.slice(start, start + batchSize);
        await withTx(db, async (tx) => {
          await readOpenWorkflowForWrite(tx, orgId, workflowId);
          await assertReferences(tx, { orgId, responsibleId, tagIds });
          await insertImportBatch(tx, {
            ...target,
            workflowId,
            stage: plan.stage,
            createdBy: actor.userId,
            actorName: session.userName,
            responsibleId,
            tagIds,
            firstVisitDate,
            now,
            visitors: chunk,
          });
        });
      }
      // 4. Publicação
      await withTx(db, async (tx) => {
        await readOpenWorkflowForWrite(tx, orgId, workflowId);
        const published = await publishImportVisitors(tx, target);
        if (published !== visitors.length) {
          throw new Error(`imports: ${published} visitantes publicados, esperava ${visitors.length}`);
        }
        if (!(await markImportCommitted(tx, { ...target, createdCount: published, now: new Date() }))) {
          throw new Error('imports: a importação não estava mais em andamento');
        }
      });
    } catch (error) {
      ctx.log.warn('importação: falhou e será desfeita', { importId: plan.importId, error: errorSummary(error) });
      try {
        await discardImport(db, target, { maxRowsPerTx });
      } catch (cleanupError) {
        ctx.log.error('importação: a limpeza falhou; fica para a limpeza das importações paradas', {
          importId: plan.importId,
          error: errorSummary(cleanupError),
        });
      }
      throw error;
    }

    const body: ImportResultJson = { import_id: plan.importId, ...plan.summary };
    return json(201, body);
  };
}

export const runImportRoute: RouteHandler = createRunImportRoute();
