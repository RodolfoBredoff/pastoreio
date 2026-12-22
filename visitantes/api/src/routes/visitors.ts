// Cadastro, detalhe, edição e exclusão de visitantes (design, "Endpoints", "Matriz de permissões",
// "Error Handling" e "Data Models"; Req. 6.1–6.10, 8.5, 9.1–9.9, 16.6).
//
// Rotas e respostas. `VisitorJson` é o `CardJson` do quadro (routes/board.ts) mais o resto do cadastro,
// então o portal pode pôr o visitante criado ou editado direto na coluna:
//   VisitorJson = CardJson & { workflow: { id, name, archived_at }, stage: StageJson, email, address,
//     first_visit_date ('AAAA-MM-DD'), origin, notes, created_by, created_by_name, created_at,
//     updated_at }
// - `POST /api/workflows/:id/visitors` (Gestor e Acolhedor) `visitorCreateSchema` → 201 `{ visitor }`.
//   Etapa: a escolhida (`stage_id`, precisa ser do workflow) ou a primeira por posição (Req. 6.1).
//   `first_visit_date` ausente: hoje em America/Sao_Paulo no instante da requisição (Req. 6.3).
//   Telefone só com dígitos (o esquema normaliza, Req. 6.5, 6.6). Responsável por `resolveResponsible`:
//   o Acolhedor fica sempre como Responsável, seja qual for o pedido (Req. 6.7); o Gestor escolhe um
//   usuário `active` da organização ou nenhum (Req. 6.8). `created_by` é o ator, `visible = true`, e
//   na mesma transação vão as tags e o evento `created` (Req. 6.10).
// - `GET /api/visitors/:id` (escopo) → 200 `{ visitor, notes: NoteJson[], events: EventJson[] }`, notas
//   e eventos do mais novo para o mais antigo. O portal junta os dois com `mergeHistory` (Req. 11.6).
// - `PATCH /api/visitors/:id` `visitorUpdateSchema` → 200 `{ visitor }`. Campo ausente mantém o valor;
//   `null` ou '' limpa (o nome e a data da primeira visita não podem ser limpos). `tag_ids` troca a
//   lista inteira (Req. 8.5). A etapa não muda aqui (`/move`, tarefa 11.2): o esquema descarta
//   `stage_id`, e um corpo só com ele dá 422 "Nenhuma alteração foi enviada.".
// - `DELETE /api/visitors/:id` (só Gestor) → 204. Apaga tags, notas, eventos e o visitante (Req. 9.8,
//   16.6; ver "Exclusão" abaixo).
//
// Permissão (`authorize` do `shared/policy.ts`), sempre depois de carregar o visitante da organização:
// - id malformado, inexistente, de outra organização ou com `visible = false` → 404 "Não encontrado"
//   (Req. 2.4); Acolhedor que não é o Responsável → 404 (Req. 9.5);
// - PATCH: `visitor.edit`. Acolhedor Responsável que não criou o visitante → 403 (Req. 9.4). Depois o
//   corpo (422). Se `responsible_id` vier diferente do atual, `visitor.changeResponsible`: Acolhedor →
//   403 (Req. 9.6). Mandar o mesmo Responsável que já está não é troca;
// - DELETE: `visitor.delete`. Acolhedor Responsável → 403 (Req. 9.7);
// - o portal esconde as ações (Req. 9.10) com o mesmo `authorize`, usando `responsible_id` e
//   `created_by` do `VisitorJson` e a organização do `GET /api/me`.
//
// Erros de cadastro e edição (422 com `field` quando é de um campo):
// - workflow arquivado → "Este workflow está arquivado"; sem etapas → "Este workflow ainda não tem
//   etapas" (tabela de erros do design; Req. 5.12, 6.9);
// - `stage_id` de outro workflow ou inexistente → "Etapa inválida" (`stage_id`);
// - Responsável inexistente, de outra organização, convidado ou desativado → "Escolha como Responsável
//   um usuário ativo da organização." (`responsible_id`);
// - tag inexistente ou de outra organização → "Uma das tags escolhidas não existe mais." (`tag_ids`).
//
// Eventos (`visitor_events`, origem `manual`, `actor_id` e `actor_name` do ator, `created_at = now`):
// - `created`: `to_stage_id`, `to_stage_name`, `to_position` e `to_kind` da etapa inicial;
// - `edited`: quando muda algum campo do cadastro ou a lista de tags. O DDL não tem coluna para a lista
//   de campos alterados (design, "Data Models"), então o evento registra só quem editou e quando, como
//   na v1;
// - `responsible_changed`: quando o Responsável muda, com `from_responsible_name` e
//   `to_responsible_name` (null quando vazio), Req. 9.9. O DDL guarda os nomes, não os ids.
// Um PATCH que não muda nada não grava linha nem evento.
//
// Concorrência no DSQL: workflow, Responsável e tags são lidos com `FOR KEY SHARE` na transação que
// grava (repos/visitors.ts e `findTagIdsForTagging` de repos/tags.ts). Arquivar ou excluir o workflow,
// remover o usuário ou excluir a tag ao mesmo tempo faz a transação que confirmar por último receber
// 40001, e o `withTx` repete com o estado novo. A etapa escolhida é protegida pela chave estrangeira
// `visitors.stage_id` (conflito conferido no DSQL pela tarefa 2.2).
//
// Exclusão (`deleteVisitorInBatches`), por causa do limite de 3.000 linhas por transação do DSQL:
// - cada transação apaga até `batchSize - 1` linhas filhas (padrão 2.900, ou seja 2.899), nesta ordem:
//   `visitor_tags`, `notes` e `visitor_events`. Nas notas o lote também para em cerca de 8 MiB de
//   texto. Se não sobrou filho, a mesma transação apaga o visitante, somando no máximo `batchSize`
//   linhas. Um visitante comum (poucas notas e eventos) sai numa transação só;
// - o visitante sai por último. Interrompida (timeout, 503), a exclusão deixa o visitante com menos
//   filhos, e repetir o DELETE continua de onde parou;
// - quem grava filho sem alterar a linha do visitante (anotações, tarefa 11.3) lê o visitante com
//   `findVisitorRecord(..., { forKeyShare: true })`, que conflita com o DELETE do visitante. A edição e
//   a movimentação alteram a linha e conflitam do mesmo jeito.
import { todayInSaoPaulo } from '@visitantes/shared/dates';
import { authorize, resolveResponsible, type VisitorRef } from '@visitantes/shared/policy';
import { visitorCreateSchema, visitorUpdateSchema, type VisitorUpdateInput } from '@visitantes/shared/validation';
import { getDb, type Db, type SqlClient } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { assertAllowed, ERROR_MESSAGES, httpError, parseOrThrow } from '../errors.ts';
import { json, noContent } from '../http.ts';
import { findTagIdsForTagging, type Tag } from '../repos/tags.ts';
import {
  addVisitorTags,
  deleteVisitorChildren,
  deleteVisitorRow,
  findUserName,
  findVisitorDetail,
  findVisitorRecord,
  hasVisitorChildren,
  insertVisitor,
  insertVisitorEvent,
  listVisitorEvents,
  listVisitorNotes,
  listVisitorTagIds,
  listVisitorTags,
  readActiveUserForAssignment,
  readWorkflowForVisitorWrite,
  removeVisitorTags,
  updateVisitorFields,
  type AssignableUser,
  type EventRecord,
  type NoteRecord,
  type VisitorDetailRecord,
  type VisitorFields,
  type VisitorRecord,
  type VisitorTarget,
} from '../repos/visitors.ts';
import { listStages, VISITOR_CHILD_TABLES } from '../repos/workflows.ts';
import type { RouteHandler } from '../router.ts';
import { cardJson, type CardJson } from './board.ts';
import { pathId, sessionOf, stageJson, type StageJson } from './workflows.ts';

/** Linhas alteradas por transação na exclusão: abaixo das 3.000 do DSQL (design, "Limites por transação"). */
export const VISITOR_DELETE_BATCH_ROWS = 2_900;

export type VisitorJson = CardJson & {
  workflow: { id: string; name: string; archived_at: string | null };
  stage: StageJson;
  email: string | null;
  address: string | null;
  /** 'AAAA-MM-DD' */
  first_visit_date: string;
  origin: string | null;
  notes: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
};

export type NoteJson = {
  id: string;
  author_id: string | null;
  author_name: string;
  body: string;
  is_contact: boolean;
  channel: string | null;
  created_at: string;
  edited_at: string | null;
};

export type EventJson = {
  id: string;
  type: string;
  origin: string;
  from_stage_id: string | null;
  to_stage_id: string | null;
  from_stage_name: string | null;
  to_stage_name: string | null;
  from_position: number | null;
  to_position: number | null;
  to_kind: string | null;
  movement_status: string | null;
  from_stage_entered_at: string | null;
  from_responsible_name: string | null;
  to_responsible_name: string | null;
  actor_id: string | null;
  actor_name: string | null;
  created_at: string;
};

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

export function visitorJson(v: VisitorDetailRecord, tags: readonly Tag[], now: Date): VisitorJson {
  return {
    ...cardJson(v, tags, v.stage, now),
    workflow: { id: v.workflow.id, name: v.workflow.name, archived_at: iso(v.workflow.archivedAt) },
    stage: stageJson({ ...v.stage, workflowId: v.workflowId }),
    email: v.email,
    address: v.address,
    first_visit_date: v.firstVisitDate,
    origin: v.origin,
    notes: v.notes,
    created_by: v.createdBy,
    created_by_name: v.createdByName,
    created_at: v.createdAt.toISOString(),
    updated_at: v.updatedAt.toISOString(),
  };
}

export function noteJson(n: NoteRecord): NoteJson {
  return {
    id: n.id,
    author_id: n.authorId,
    author_name: n.authorName,
    body: n.body,
    is_contact: n.isContact,
    channel: n.channel,
    created_at: n.createdAt.toISOString(),
    edited_at: iso(n.editedAt),
  };
}

export function eventJson(e: EventRecord): EventJson {
  return {
    id: e.id,
    type: e.type,
    origin: e.origin,
    from_stage_id: e.fromStageId,
    to_stage_id: e.toStageId,
    from_stage_name: e.fromStageName,
    to_stage_name: e.toStageName,
    from_position: e.fromPosition,
    to_position: e.toPosition,
    to_kind: e.toKind,
    movement_status: e.movementStatus,
    from_stage_entered_at: iso(e.fromStageEnteredAt),
    from_responsible_name: e.fromResponsibleName,
    to_responsible_name: e.toResponsibleName,
    actor_id: e.actorId,
    actor_name: e.actorName,
    created_at: e.createdAt.toISOString(),
  };
}

/** O visitante como a política vê. */
export function visitorRef(v: Pick<VisitorRecord, 'organizationId' | 'responsibleId' | 'createdBy'>): VisitorRef {
  return { orgId: v.organizationId, responsibleId: v.responsibleId, createdBy: v.createdBy };
}

function visitorTarget(orgId: string, ctxId: string): VisitorTarget {
  return { orgId, visitorId: ctxId };
}

/** Visitante já gravado nesta transação, no formato da resposta. */
async function loadVisitorJson(tx: SqlClient, target: VisitorTarget, now: Date): Promise<VisitorJson> {
  const detail = await findVisitorDetail(tx, target);
  if (detail === null) throw new Error('visitors: visitante sumiu dentro da transação');
  return visitorJson(detail, await listVisitorTags(tx, target), now);
}

/** Responsável escolhido: usuário `active` da organização, lido com `FOR KEY SHARE`; senão 422. */
async function assertAssignable(tx: SqlClient, orgId: string, userId: string): Promise<AssignableUser> {
  const user = await readActiveUserForAssignment(tx, { orgId, userId });
  if (user === null) throw httpError.validation(ERROR_MESSAGES.invalidResponsible, 'responsible_id');
  return user;
}

/** Tags pedidas, todas da organização (lidas com `FOR KEY SHARE`); senão 422. */
async function assertTags(tx: SqlClient, orgId: string, tagIds: readonly string[]): Promise<string[]> {
  const found = new Set(await findTagIdsForTagging(tx, { orgId, tagIds }));
  if (tagIds.some((id) => !found.has(id))) throw httpError.validation(ERROR_MESSAGES.invalidTag, 'tag_ids');
  return [...tagIds];
}

/** Campos do cadastro depois do PATCH: ausente mantém, `null` limpa (o esquema já trocou '' por null). */
export function mergeVisitorFields(current: VisitorRecord, input: VisitorUpdateInput): Omit<VisitorFields, 'responsibleId'> {
  const keep = <T>(value: T | undefined, old: T): T => (value === undefined ? old : value);
  return {
    fullName: keep(input.full_name, current.fullName),
    phone: keep(input.phone, current.phone),
    email: keep(input.email, current.email),
    address: keep(input.address, current.address),
    firstVisitDate: keep(input.first_visit_date, current.firstVisitDate),
    origin: keep(input.origin, current.origin),
    notes: keep(input.notes, current.notes),
  };
}

const EDITABLE: readonly (keyof Omit<VisitorFields, 'responsibleId'>)[] = [
  'fullName',
  'phone',
  'email',
  'address',
  'firstVisitDate',
  'origin',
  'notes',
];

/** `true` se algum campo do cadastro (fora o Responsável) mudou. */
export function fieldsChanged(current: VisitorRecord, next: Omit<VisitorFields, 'responsibleId'>): boolean {
  return EDITABLE.some((key) => current[key] !== next[key]);
}

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------

/** `POST /api/workflows/:id/visitors` (Gestor e Acolhedor). */
export const createVisitorRoute: RouteHandler = async (ctx) => {
  const session = sessionOf(ctx);
  const { actor } = session;
  const workflowId = pathId(ctx, 'id');
  const input = parseOrThrow(visitorCreateSchema, ctx.body);
  const now = new Date(ctx.now);
  const orgId = actor.orgId;

  const visitor = await withTx(getDb(), async (tx) => {
    const workflow = await readWorkflowForVisitorWrite(tx, { orgId, workflowId });
    if (workflow === null) throw httpError.notFound();
    if (workflow.archivedAt !== null) throw httpError.validation(ERROR_MESSAGES.workflowArchived);
    const stages = await listStages(tx, { orgId, workflowId });
    if (stages.length === 0) throw httpError.validation(ERROR_MESSAGES.workflowWithoutStages);
    const stage = input.stage_id === undefined ? stages[0] : stages.find((s) => s.id === input.stage_id);
    if (stage === undefined) throw httpError.validation(ERROR_MESSAGES.invalidStage, 'stage_id');

    const responsibleId = resolveResponsible(actor, input.responsible_id);
    if (responsibleId !== null) await assertAssignable(tx, orgId, responsibleId);
    const tagIds = await assertTags(tx, orgId, input.tag_ids);

    const visitorId = await insertVisitor(tx, {
      orgId,
      workflowId,
      stageId: stage.id,
      createdBy: actor.userId,
      responsibleId,
      fullName: input.full_name,
      phone: input.phone ?? null,
      email: input.email ?? null,
      address: input.address ?? null,
      firstVisitDate: input.first_visit_date ?? todayInSaoPaulo(now),
      origin: input.origin ?? null,
      notes: input.notes ?? null,
      now,
    });
    const target = visitorTarget(orgId, visitorId);
    await addVisitorTags(tx, { ...target, tagIds });
    await insertVisitorEvent(tx, {
      ...target,
      type: 'created',
      origin: 'manual',
      toStageId: stage.id,
      toStageName: stage.name,
      toPosition: stage.position,
      toKind: stage.kind,
      actorId: actor.userId,
      actorName: session.userName,
      now,
    });
    return loadVisitorJson(tx, target, now);
  });
  return json(201, { visitor });
};

/** `GET /api/visitors/:id`: o visitante com notas e eventos. */
export const getVisitorRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const target = visitorTarget(actor.orgId, pathId(ctx, 'id'));
  const now = new Date(ctx.now);
  const body = await withTx(getDb(), async (tx) => {
    const detail = await findVisitorDetail(tx, target);
    if (detail === null) throw httpError.notFound();
    assertAllowed(authorize(actor, 'visitor.read', visitorRef(detail)));
    const tags = await listVisitorTags(tx, target);
    const notes = await listVisitorNotes(tx, target);
    const events = await listVisitorEvents(tx, target);
    return { visitor: visitorJson(detail, tags, now), notes: notes.map(noteJson), events: events.map(eventJson) };
  });
  return json(200, body);
};

/** `PATCH /api/visitors/:id`: cadastro, tags e (só o Gestor) Responsável. */
export const updateVisitorRoute: RouteHandler = async (ctx) => {
  const session = sessionOf(ctx);
  const { actor } = session;
  const target = visitorTarget(actor.orgId, pathId(ctx, 'id'));
  const now = new Date(ctx.now);

  const visitor = await withTx(getDb(), async (tx) => {
    const current = await findVisitorRecord(tx, target);
    if (current === null) throw httpError.notFound();
    const ref = visitorRef(current);
    assertAllowed(authorize(actor, 'visitor.edit', ref));
    const input = parseOrThrow(visitorUpdateSchema, ctx.body);
    const fields = mergeVisitorFields(current, input);

    let responsibleId = current.responsibleId;
    let responsibleChange: { fromName: string | null; toName: string | null } | null = null;
    if (input.responsible_id !== undefined && input.responsible_id !== current.responsibleId) {
      assertAllowed(authorize(actor, 'visitor.changeResponsible', ref));
      responsibleId = resolveResponsible(actor, input.responsible_id);
      const toName = responsibleId === null ? null : (await assertAssignable(tx, target.orgId, responsibleId)).name;
      const fromName =
        current.responsibleId === null ? null : await findUserName(tx, { orgId: target.orgId, userId: current.responsibleId });
      responsibleChange = { fromName, toName };
    }

    let toAdd: string[] = [];
    let toRemove: string[] = [];
    if (input.tag_ids !== undefined) {
      const wanted = await assertTags(tx, target.orgId, input.tag_ids);
      const had = new Set(await listVisitorTagIds(tx, target));
      const wantedSet = new Set(wanted);
      toAdd = wanted.filter((id) => !had.has(id));
      toRemove = [...had].filter((id) => !wantedSet.has(id));
    }

    const edited = fieldsChanged(current, fields) || toAdd.length > 0 || toRemove.length > 0;
    if (edited || responsibleChange !== null) {
      // Regravar a linha mesmo quando só as tags mudam: assim a edição conflita com uma exclusão
      // simultânea do visitante (ver o cabeçalho).
      await updateVisitorFields(tx, { ...target, fields: { ...fields, responsibleId }, now });
      await removeVisitorTags(tx, { ...target, tagIds: toRemove });
      await addVisitorTags(tx, { ...target, tagIds: toAdd });
      const base = { ...target, origin: 'manual' as const, actorId: actor.userId, actorName: session.userName, now };
      if (edited) await insertVisitorEvent(tx, { ...base, type: 'edited' });
      if (responsibleChange !== null) {
        await insertVisitorEvent(tx, {
          ...base,
          type: 'responsible_changed',
          fromResponsibleName: responsibleChange.fromName,
          toResponsibleName: responsibleChange.toName,
        });
      }
    }
    return loadVisitorJson(tx, target, now);
  });
  return json(200, { visitor });
};

/** Tamanho do lote: inteiro de 2 (um filho e o visitante) a `VISITOR_DELETE_BATCH_ROWS`. */
function checkBatchSize(batchSize: number = VISITOR_DELETE_BATCH_ROWS): number {
  if (!Number.isInteger(batchSize) || batchSize < 2 || batchSize > VISITOR_DELETE_BATCH_ROWS) {
    throw new RangeError(`batchSize deve ser um inteiro de 2 a ${VISITOR_DELETE_BATCH_ROWS}`);
  }
  return batchSize;
}

export type VisitorDeletion = {
  /** Linhas apagadas em cada transação confirmada, na ordem (a última inclui o visitante). */
  transactions: number[];
  /** `false` se outra requisição apagou o visitante no meio do caminho. */
  visitorDeleted: boolean;
};

/**
 * Apaga tags, notas e eventos do visitante em lotes e, por último, o visitante (ver "Exclusão" no
 * cabeçalho). Cada lote é um `withTx` próprio e altera no máximo `batchSize` linhas. Não confere
 * permissão: a rota faz isso antes.
 */
export async function deleteVisitorInBatches(
  db: Db,
  target: VisitorTarget,
  options: { batchSize?: number } = {},
): Promise<VisitorDeletion> {
  const batchSize = checkBatchSize(options.batchSize);
  // Uma linha fica reservada para o próprio visitante, na última transação.
  const childrenPerTx = batchSize - 1;
  const transactions: number[] = [];
  for (;;) {
    const step = await withTx(db, async (tx) => {
      let removed = 0;
      for (const table of VISITOR_CHILD_TABLES) {
        if (removed >= childrenPerTx) break;
        removed += await deleteVisitorChildren(tx, { ...target, table, limit: childrenPerTx - removed });
      }
      if (await hasVisitorChildren(tx, target)) {
        // No mesmo snapshot, sobrou filho só se o lote encheu (ou o corte de bytes das notas parou).
        if (removed === 0) throw new Error('visitors: a exclusão não apagou nenhum filho do visitante');
        return { rows: removed, done: false, deleted: false };
      }
      const deleted = await deleteVisitorRow(tx, target);
      return { rows: removed + (deleted ? 1 : 0), done: true, deleted };
    });
    transactions.push(step.rows);
    if (step.done) return { transactions, visitorDeleted: step.deleted };
  }
}

/** `DELETE /api/visitors/:id` (Gestor). `batchSize` só muda nos testes. */
export function createDeleteVisitorRoute(options: { batchSize?: number } = {}): RouteHandler {
  const batchSize = checkBatchSize(options.batchSize);
  return async (ctx) => {
    const { actor } = sessionOf(ctx);
    const target = visitorTarget(actor.orgId, pathId(ctx, 'id'));
    const db = getDb();
    await withTx(db, async (tx) => {
      const current = await findVisitorRecord(tx, target);
      if (current === null) throw httpError.notFound();
      assertAllowed(authorize(actor, 'visitor.delete', visitorRef(current)));
    });
    await deleteVisitorInBatches(db, target, { batchSize });
    return noContent();
  };
}

export const deleteVisitorRoute: RouteHandler = createDeleteVisitorRoute();
