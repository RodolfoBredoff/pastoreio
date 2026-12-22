// SQL de `visitors`, `visitor_tags`, `notes` e `visitor_events` usado pelo cadastro, pelo quadro, pelo
// detalhe e pela exclusão de visitantes (tarefa 11.1; Req. 6, 8.5, 9, 10.1, 10.2, 16.6).
//
// Regras de toda leitura:
// - filtra `organization_id` (Req. 2.3). As leituras com `FOR KEY SHARE` procuram só pela chave
//   primária, o mesmo formato de `lockWorkflow` (repos/workflows.ts), e conferem a organização no
//   código: linha de outra organização volta `null`, como inexistente;
// - visitante com `visible = false` (importação ainda não publicada, Req. 12.14) não existe para o
//   quadro, o detalhe, a edição nem a exclusão.
//
// Escopo do quadro por perfil (Req. 9.1, 9.2): `visitorReadScope` é a única fonte do filtro SQL. Ele
// equivale a `authorize(actor, 'visitor.read', visitante)` do `shared/policy.ts` aplicado a cada
// visitante (a tarefa 11.4 compara os dois em dados gerados):
// - Gestor: `organization_id = ator.orgId` (todo visitante da organização dá `allow`);
// - Acolhedor: `organization_id = ator.orgId AND responsible_id = ator.userId`. Responsável de outro
//   usuário ou vazio dá `not_found` na política; no SQL, `NULL = $n` não é verdadeiro, então o
//   visitante sem Responsável também fica de fora.
//
// `FOR KEY SHARE` no DSQL ("Concurrency control in Aurora DSQL"): a leitura não trava, mas a
// transação falha no COMMIT (40001, OC000) se outra apagou a linha, mudou uma coluna de chave (membro
// de índice único) ou leu com `FOR UPDATE` e confirmou antes. UPDATE só de colunas comuns não
// conflita, e duas leituras `FOR KEY SHARE` também não. Uso aqui:
// - `readWorkflowForVisitorWrite`: arquivar muda `unique_slot` (coluna da UNIQUE de workflows) e
//   excluir apaga a linha; os dois conflitam com o cadastro, que assim nunca grava num workflow que
//   acabou de ser arquivado. Dois cadastros no mesmo workflow não conflitam entre si;
// - `readActiveUserForAssignment`: a remoção do usuário apaga a linha no fim (routes/users.ts), o que
//   conflita com quem o escolheu como Responsável na mesma hora. A desativação só muda `status`
//   (coluna comum) e não conflita: o visitante fica com um Responsável desativado, como os que ele já
//   tinha (Req. 4.4), e a remoção limpa os dois em lotes;
// - `findVisitorRecord(..., { forKeyShare: true })`: para quem grava filhos do visitante sem alterar a
//   linha dele (as anotações da tarefa 11.3). A exclusão apaga a linha do visitante na última
//   transação e conflita com essa leitura, então nenhuma nota fica órfã.
// A edição (PATCH) não precisa disso: ela grava a linha do visitante, o que já conflita com o DELETE.
import type { Actor } from '@visitantes/shared/policy';
import type { EventOrigin, MovementStatus, NoteChannel, StageKind, VisitorEventType } from '@visitantes/shared/types';
import type { SqlClient } from '../db/client.ts';
import { toEpochMs } from './convert.ts';
import type { Tag } from './tags.ts';
import { takeWithinBytes } from './users.ts';
import type { VisitorChildTable } from './workflows.ts';

export type VisitorTarget = { orgId: string; visitorId: string };

/** Pedaço de WHERE com os parâmetros dele. */
export type SqlScope = { clause: string; params: unknown[] };

const ALIAS = /^[a-z_][a-z0-9_]*$/;

/**
 * Filtro SQL dos visitantes que o ator pode ler (`visitor.read`; ver o cabeçalho). `alias` é o nome
 * da tabela `visitors` na consulta; os parâmetros começam em `$firstParam`. Não inclui
 * `visible = true`: quem lista acrescenta.
 */
export function visitorReadScope(actor: Actor, alias: string, firstParam = 1): SqlScope {
  if (!ALIAS.test(alias)) throw new Error('visitorReadScope: alias inválido');
  if (!Number.isInteger(firstParam) || firstParam < 1) throw new Error('visitorReadScope: parâmetro inicial inválido');
  switch (actor.role) {
    case 'gestor':
      return { clause: `${alias}.organization_id = $${firstParam}`, params: [actor.orgId] };
    case 'acolhedor':
      return {
        clause: `(${alias}.organization_id = $${firstParam} AND ${alias}.responsible_id = $${firstParam + 1})`,
        params: [actor.orgId, actor.userId],
      };
    default: {
      const unknownRole: never = actor.role;
      throw new Error(`visitorReadScope: perfil desconhecido ${String(unknownRole)}`);
    }
  }
}

function toDate(value: unknown, what: string): Date {
  const ms = toEpochMs(value);
  if (ms === null) throw new Error(`visitors: ${what} inválido no banco`);
  return new Date(ms);
}

function toOptionalDate(value: unknown, what: string): Date | null {
  return value == null ? null : toDate(value, what);
}

// ---------------------------------------------------------------------------
// Leituras para gravar (FOR KEY SHARE)
// ---------------------------------------------------------------------------

export type WorkflowForWrite = { id: string; name: string; archivedAt: Date | null };

/** Workflow lido com `FOR KEY SHARE` (ver o cabeçalho). `null` se não existe ou é de outra organização. */
export async function readWorkflowForVisitorWrite(
  sql: SqlClient,
  target: { orgId: string; workflowId: string },
): Promise<WorkflowForWrite | null> {
  const { rows } = await sql.query<{ id: string; organization_id: string; name: string; archived_at: unknown }>(
    'SELECT id, organization_id, name, archived_at FROM workflows WHERE id = $1 FOR KEY SHARE',
    [target.workflowId],
  );
  const row = rows[0];
  if (row === undefined || row.organization_id !== target.orgId) return null;
  return { id: row.id, name: row.name, archivedAt: toOptionalDate(row.archived_at, 'archived_at') };
}

/** Usuário que pode ser Responsável (Req. 6.8). */
export type AssignableUser = { id: string; name: string };

/**
 * O usuário, lido com `FOR KEY SHARE` (ver o cabeçalho), se ele é da organização e está `active`;
 * senão `null`.
 */
export async function readActiveUserForAssignment(
  sql: SqlClient,
  target: { orgId: string; userId: string },
): Promise<AssignableUser | null> {
  const { rows } = await sql.query<{ id: string; organization_id: string; name: string; status: string }>(
    'SELECT id, organization_id, name, status FROM users WHERE id = $1 FOR KEY SHARE',
    [target.userId],
  );
  const row = rows[0];
  if (row === undefined || row.organization_id !== target.orgId || row.status !== 'active') return null;
  return { id: row.id, name: row.name };
}

/** Nome do usuário da organização, em qualquer situação, ou `null`. */
export async function findUserName(sql: SqlClient, target: { orgId: string; userId: string }): Promise<string | null> {
  const { rows } = await sql.query<{ name: string }>('SELECT name FROM users WHERE id = $1 AND organization_id = $2', [
    target.userId,
    target.orgId,
  ]);
  return rows[0]?.name ?? null;
}

// ---------------------------------------------------------------------------
// Visitante
// ---------------------------------------------------------------------------

/** Linha de `visitors` (sem `legacy_id` e `import_id`). */
export type VisitorRecord = {
  id: string;
  organizationId: string;
  workflowId: string;
  stageId: string;
  responsibleId: string | null;
  createdBy: string | null;
  fullName: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  /** 'AAAA-MM-DD' */
  firstVisitDate: string;
  origin: string | null;
  notes: string | null;
  stageEnteredAt: Date;
  visible: boolean;
  createdAt: Date;
  updatedAt: Date;
};

// `to_char` devolve a data sem depender do DateStyle da sessão (o `pg` converteria `date` em Date
// à meia-noite local, o que muda o dia conforme o fuso da Lambda).
const VISITOR_COLUMNS = `id, organization_id, workflow_id, stage_id, responsible_id, created_by, full_name, phone,
  email, address, to_char(first_visit_date, 'YYYY-MM-DD') AS first_visit_date, origin, notes, stage_entered_at,
  visible, created_at, updated_at`;

type VisitorRow = {
  id: string;
  organization_id: string;
  workflow_id: string;
  stage_id: string;
  responsible_id: string | null;
  created_by: string | null;
  full_name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  first_visit_date: string;
  origin: string | null;
  notes: string | null;
  stage_entered_at: unknown;
  visible: boolean;
  created_at: unknown;
  updated_at: unknown;
};

function toVisitor(row: VisitorRow): VisitorRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    workflowId: row.workflow_id,
    stageId: row.stage_id,
    responsibleId: row.responsible_id,
    createdBy: row.created_by,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email,
    address: row.address,
    firstVisitDate: row.first_visit_date,
    origin: row.origin,
    notes: row.notes,
    stageEnteredAt: toDate(row.stage_entered_at, 'stage_entered_at'),
    visible: row.visible === true,
    createdAt: toDate(row.created_at, 'created_at'),
    updatedAt: toDate(row.updated_at, 'updated_at'),
  };
}

/**
 * Visitante publicado da organização, ou `null` (inexistente, de outra organização ou com
 * `visible = false`). Com `forKeyShare`, a linha é lida com `FOR KEY SHARE` (ver o cabeçalho).
 */
export async function findVisitorRecord(
  sql: SqlClient,
  target: VisitorTarget,
  options: { forKeyShare?: boolean } = {},
): Promise<VisitorRecord | null> {
  const lock = options.forKeyShare === true ? ' FOR KEY SHARE' : '';
  const { rows } = await sql.query<VisitorRow>(`SELECT ${VISITOR_COLUMNS} FROM visitors WHERE id = $1${lock}`, [
    target.visitorId,
  ]);
  const row = rows[0];
  if (row === undefined || row.organization_id !== target.orgId || row.visible !== true) return null;
  return toVisitor(row);
}

/** Etapa e workflow do visitante, como o detalhe mostra. */
export type VisitorStage = {
  id: string;
  name: string;
  position: number;
  color: string;
  expectedDays: number | null;
  kind: StageKind;
};

/** Visitante com os nomes do Responsável e do criador, a etapa e o workflow. */
export type VisitorDetailRecord = VisitorRecord & {
  responsibleName: string | null;
  createdByName: string | null;
  workflow: { id: string; name: string; archivedAt: Date | null };
  stage: VisitorStage;
};

const SELECT_DETAIL = `SELECT v.id, v.organization_id, v.workflow_id, v.stage_id, v.responsible_id, v.created_by,
    v.full_name, v.phone, v.email, v.address, to_char(v.first_visit_date, 'YYYY-MM-DD') AS first_visit_date,
    v.origin, v.notes, v.stage_entered_at, v.visible, v.created_at, v.updated_at,
    r.name AS responsible_name, c.name AS created_by_name,
    w.name AS workflow_name, w.archived_at AS workflow_archived_at,
    s.name AS stage_name, s.position AS stage_position, s.color AS stage_color,
    s.expected_days AS stage_expected_days, s.kind AS stage_kind
  FROM visitors v
  JOIN workflows w ON w.id = v.workflow_id
  JOIN stages s ON s.id = v.stage_id
  LEFT JOIN users r ON r.id = v.responsible_id AND r.organization_id = v.organization_id
  LEFT JOIN users c ON c.id = v.created_by AND c.organization_id = v.organization_id
  WHERE v.id = $1 AND v.organization_id = $2 AND v.visible = true`;

type DetailRow = VisitorRow & {
  responsible_name: string | null;
  created_by_name: string | null;
  workflow_name: string;
  workflow_archived_at: unknown;
  stage_name: string;
  stage_position: number;
  stage_color: string;
  stage_expected_days: number | null;
  stage_kind: StageKind;
};

/** Detalhe do visitante publicado da organização, ou `null`. */
export async function findVisitorDetail(sql: SqlClient, target: VisitorTarget): Promise<VisitorDetailRecord | null> {
  const { rows } = await sql.query<DetailRow>(SELECT_DETAIL, [target.visitorId, target.orgId]);
  const row = rows[0];
  if (row === undefined) return null;
  return {
    ...toVisitor(row),
    responsibleName: row.responsible_name,
    createdByName: row.created_by_name,
    workflow: {
      id: row.workflow_id,
      name: row.workflow_name,
      archivedAt: toOptionalDate(row.workflow_archived_at, 'archived_at'),
    },
    stage: {
      id: row.stage_id,
      name: row.stage_name,
      position: row.stage_position,
      color: row.stage_color,
      expectedDays: row.stage_expected_days,
      kind: row.stage_kind,
    },
  };
}

/** Campos do cadastro que o PATCH pode mudar, mais o Responsável. */
export type VisitorFields = {
  fullName: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  /** 'AAAA-MM-DD' */
  firstVisitDate: string;
  origin: string | null;
  notes: string | null;
  responsibleId: string | null;
};

/** Grava um visitante publicado (`visible = true`) e devolve o id. */
export async function insertVisitor(
  sql: SqlClient,
  input: VisitorFields & { orgId: string; workflowId: string; stageId: string; createdBy: string; now: Date },
): Promise<string> {
  const { rows } = await sql.query<{ id: string }>(
    `INSERT INTO visitors (organization_id, workflow_id, stage_id, responsible_id, created_by, full_name, phone, email,
       address, first_visit_date, origin, notes, stage_entered_at, visible, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $12, $13, true, $13, $13)
     RETURNING id`,
    [
      input.orgId,
      input.workflowId,
      input.stageId,
      input.responsibleId,
      input.createdBy,
      input.fullName,
      input.phone,
      input.email,
      input.address,
      input.firstVisitDate,
      input.origin,
      input.notes,
      input.now,
    ],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('visitors: INSERT não devolveu linha');
  return id;
}

/** Regrava os campos do cadastro e o Responsável. `false` se o visitante não é da organização. */
export async function updateVisitorFields(
  sql: SqlClient,
  input: VisitorTarget & { fields: VisitorFields; now: Date },
): Promise<boolean> {
  const f = input.fields;
  const result = await sql.query(
    `UPDATE visitors SET full_name = $3, phone = $4, email = $5, address = $6, first_visit_date = $7::date,
        origin = $8, notes = $9, responsible_id = $10, updated_at = $11
      WHERE id = $1 AND organization_id = $2`,
    [
      input.visitorId,
      input.orgId,
      f.fullName,
      f.phone,
      f.email,
      f.address,
      f.firstVisitDate,
      f.origin,
      f.notes,
      f.responsibleId,
      input.now,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Tags do visitante
// ---------------------------------------------------------------------------

/** Ids das tags do visitante. */
export async function listVisitorTagIds(sql: SqlClient, target: VisitorTarget): Promise<string[]> {
  const { rows } = await sql.query<{ tag_id: string }>(
    'SELECT tag_id FROM visitor_tags WHERE organization_id = $1 AND visitor_id = $2',
    [target.orgId, target.visitorId],
  );
  return rows.map((r) => r.tag_id);
}

/** Tags do visitante com nome e cor, em ordem de `name_key`. */
export async function listVisitorTags(sql: SqlClient, target: VisitorTarget): Promise<Tag[]> {
  const { rows } = await sql.query<Tag>(
    `SELECT t.id, t.name, t.color FROM visitor_tags vt
       JOIN tags t ON t.id = vt.tag_id AND t.organization_id = vt.organization_id
      WHERE vt.organization_id = $1 AND vt.visitor_id = $2
      ORDER BY t.name_key, t.id`,
    [target.orgId, target.visitorId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, color: r.color }));
}

/**
 * Aplica as tags ao visitante. As tags devem ter sido lidas com `findTagIdsForTagging` na mesma
 * transação (repos/tags.ts). Devolve quantos vínculos gravou.
 */
export async function addVisitorTags(
  sql: SqlClient,
  input: VisitorTarget & { tagIds: readonly string[] },
): Promise<number> {
  if (input.tagIds.length === 0) return 0;
  const result = await sql.query(
    `INSERT INTO visitor_tags (visitor_id, tag_id, organization_id)
     SELECT $1::uuid, t, $2::uuid FROM unnest($3::uuid[]) AS t`,
    [input.visitorId, input.orgId, [...input.tagIds]],
  );
  return result.rowCount ?? 0;
}

/** Tira as tags do visitante. Devolve quantos vínculos apagou. */
export async function removeVisitorTags(
  sql: SqlClient,
  input: VisitorTarget & { tagIds: readonly string[] },
): Promise<number> {
  if (input.tagIds.length === 0) return 0;
  const result = await sql.query(
    'DELETE FROM visitor_tags WHERE organization_id = $1 AND visitor_id = $2 AND tag_id = ANY($3::uuid[])',
    [input.orgId, input.visitorId, [...input.tagIds]],
  );
  return result.rowCount ?? 0;
}

// ---------------------------------------------------------------------------
// Quadro
// ---------------------------------------------------------------------------

/** Card do quadro, como sai do banco. */
export type BoardCardRecord = {
  id: string;
  stageId: string;
  fullName: string;
  phone: string | null;
  responsibleId: string | null;
  responsibleName: string | null;
  stageEnteredAt: Date;
};

/**
 * Visitantes publicados do workflow no escopo do ator, em ordem de entrada na etapa (como na v1) e
 * id. Uma consulta para o quadro inteiro.
 */
export async function listBoardCards(sql: SqlClient, actor: Actor, workflowId: string): Promise<BoardCardRecord[]> {
  const scope = visitorReadScope(actor, 'v', 1);
  const w = scope.params.length + 1;
  const { rows } = await sql.query<{
    id: string;
    stage_id: string;
    full_name: string;
    phone: string | null;
    responsible_id: string | null;
    responsible_name: string | null;
    stage_entered_at: unknown;
  }>(
    `SELECT v.id, v.stage_id, v.full_name, v.phone, v.responsible_id, r.name AS responsible_name, v.stage_entered_at
       FROM visitors v
       LEFT JOIN users r ON r.id = v.responsible_id AND r.organization_id = v.organization_id
      WHERE ${scope.clause} AND v.workflow_id = $${w} AND v.visible = true
      ORDER BY v.stage_entered_at, v.id`,
    [...scope.params, workflowId],
  );
  return rows.map((row) => ({
    id: row.id,
    stageId: row.stage_id,
    fullName: row.full_name,
    phone: row.phone,
    responsibleId: row.responsible_id,
    responsibleName: row.responsible_name,
    stageEnteredAt: toDate(row.stage_entered_at, 'stage_entered_at'),
  }));
}

/**
 * Tags dos visitantes de `listBoardCards` (mesmo escopo e filtros), por visitante, cada lista em
 * ordem de `name_key`. Uma consulta para o quadro inteiro.
 */
export async function listBoardTags(sql: SqlClient, actor: Actor, workflowId: string): Promise<Map<string, Tag[]>> {
  const scope = visitorReadScope(actor, 'v', 1);
  const w = scope.params.length + 1;
  const { rows } = await sql.query<{ visitor_id: string; id: string; name: string; color: string }>(
    `SELECT vt.visitor_id, t.id, t.name, t.color
       FROM visitor_tags vt
       JOIN visitors v ON v.id = vt.visitor_id
       JOIN tags t ON t.id = vt.tag_id AND t.organization_id = v.organization_id
      WHERE ${scope.clause} AND v.workflow_id = $${w} AND v.visible = true
      ORDER BY vt.visitor_id, t.name_key, t.id`,
    [...scope.params, workflowId],
  );
  const byVisitor = new Map<string, Tag[]>();
  for (const row of rows) {
    const list = byVisitor.get(row.visitor_id) ?? [];
    list.push({ id: row.id, name: row.name, color: row.color });
    byVisitor.set(row.visitor_id, list);
  }
  return byVisitor;
}

// ---------------------------------------------------------------------------
// Histórico (notas e eventos)
// ---------------------------------------------------------------------------

export type NoteRecord = {
  id: string;
  authorId: string | null;
  authorName: string;
  body: string;
  isContact: boolean;
  channel: NoteChannel | null;
  createdAt: Date;
  editedAt: Date | null;
};

/** Notas do visitante, da mais nova para a mais antiga (e por id). */
export async function listVisitorNotes(sql: SqlClient, target: VisitorTarget): Promise<NoteRecord[]> {
  const { rows } = await sql.query<{
    id: string;
    author_id: string | null;
    author_name: string;
    body: string;
    is_contact: boolean;
    channel: NoteChannel | null;
    created_at: unknown;
    edited_at: unknown;
  }>(
    `SELECT id, author_id, author_name, body, is_contact, channel, created_at, edited_at
       FROM notes WHERE organization_id = $1 AND visitor_id = $2
      ORDER BY created_at DESC, id`,
    [target.orgId, target.visitorId],
  );
  return rows.map((row) => ({
    id: row.id,
    authorId: row.author_id,
    authorName: row.author_name,
    body: row.body,
    isContact: row.is_contact === true,
    channel: row.channel,
    createdAt: toDate(row.created_at, 'created_at'),
    editedAt: toOptionalDate(row.edited_at, 'edited_at'),
  }));
}

export type EventRecord = {
  id: string;
  type: VisitorEventType;
  origin: EventOrigin;
  fromStageId: string | null;
  toStageId: string | null;
  fromStageName: string | null;
  toStageName: string | null;
  fromPosition: number | null;
  toPosition: number | null;
  toKind: StageKind | null;
  movementStatus: MovementStatus | null;
  fromStageEnteredAt: Date | null;
  fromResponsibleName: string | null;
  toResponsibleName: string | null;
  actorId: string | null;
  actorName: string | null;
  createdAt: Date;
};

const EVENT_COLUMNS = `id, type, origin, from_stage_id, to_stage_id, from_stage_name, to_stage_name, from_position,
  to_position, to_kind, movement_status, from_stage_entered_at, from_responsible_name, to_responsible_name,
  actor_id, actor_name, created_at`;

/** Eventos do visitante, do mais novo para o mais antigo (e por id). */
export async function listVisitorEvents(sql: SqlClient, target: VisitorTarget): Promise<EventRecord[]> {
  const { rows } = await sql.query<{
    id: string;
    type: VisitorEventType;
    origin: EventOrigin;
    from_stage_id: string | null;
    to_stage_id: string | null;
    from_stage_name: string | null;
    to_stage_name: string | null;
    from_position: number | null;
    to_position: number | null;
    to_kind: StageKind | null;
    movement_status: MovementStatus | null;
    from_stage_entered_at: unknown;
    from_responsible_name: string | null;
    to_responsible_name: string | null;
    actor_id: string | null;
    actor_name: string | null;
    created_at: unknown;
  }>(
    `SELECT ${EVENT_COLUMNS} FROM visitor_events WHERE organization_id = $1 AND visitor_id = $2
      ORDER BY created_at DESC, id`,
    [target.orgId, target.visitorId],
  );
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    origin: row.origin,
    fromStageId: row.from_stage_id,
    toStageId: row.to_stage_id,
    fromStageName: row.from_stage_name,
    toStageName: row.to_stage_name,
    fromPosition: row.from_position,
    toPosition: row.to_position,
    toKind: row.to_kind,
    movementStatus: row.movement_status,
    fromStageEnteredAt: toOptionalDate(row.from_stage_entered_at, 'from_stage_entered_at'),
    fromResponsibleName: row.from_responsible_name,
    toResponsibleName: row.to_responsible_name,
    actorId: row.actor_id,
    actorName: row.actor_name,
    createdAt: toDate(row.created_at, 'created_at'),
  }));
}

/** Evento novo. Campos ausentes ficam NULL. */
export type NewVisitorEvent = VisitorTarget & {
  type: VisitorEventType;
  origin: EventOrigin;
  toStageId?: string;
  toStageName?: string;
  toPosition?: number;
  toKind?: StageKind;
  fromResponsibleName?: string | null;
  toResponsibleName?: string | null;
  actorId: string;
  actorName: string;
  now: Date;
};

/** Grava um evento de `created`, `edited` ou `responsible_changed`. */
export async function insertVisitorEvent(sql: SqlClient, e: NewVisitorEvent): Promise<void> {
  await sql.query(
    `INSERT INTO visitor_events (organization_id, visitor_id, type, origin, to_stage_id, to_stage_name, to_position,
       to_kind, from_responsible_name, to_responsible_name, actor_id, actor_name, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      e.orgId,
      e.visitorId,
      e.type,
      e.origin,
      e.toStageId ?? null,
      e.toStageName ?? null,
      e.toPosition ?? null,
      e.toKind ?? null,
      e.fromResponsibleName ?? null,
      e.toResponsibleName ?? null,
      e.actorId,
      e.actorName,
      e.now,
    ],
  );
}

// ---------------------------------------------------------------------------
// Exclusão em lotes (Req. 9.8, 16.6; orquestrada por routes/visitors.ts)
// ---------------------------------------------------------------------------

/**
 * Bytes de texto das notas apagadas por transação. O DSQL recusa transação acima de 10 MiB
 * (design, "Limites por transação"), e 2.900 notas de 2.000 caracteres passam disso. Não foi medido
 * se um DELETE conta o tamanho da linha nesse limite; o corte deixa a exclusão segura nos dois casos.
 */
export const VISITOR_DELETE_TEXT_BYTES = 8 * 1024 * 1024;

/**
 * Apaga até `limit` linhas de `table` do visitante. Nas notas, para também em cerca de
 * `VISITOR_DELETE_TEXT_BYTES` de texto (sempre leva pelo menos uma). Devolve quantas apagou.
 */
export async function deleteVisitorChildren(
  sql: SqlClient,
  target: VisitorTarget & { table: VisitorChildTable; limit: number },
): Promise<number> {
  const params = [target.orgId, target.visitorId, target.limit];
  if (target.table === 'visitor_tags') {
    const result = await sql.query(
      `DELETE FROM visitor_tags WHERE (visitor_id, tag_id) IN (
         SELECT visitor_id, tag_id FROM visitor_tags WHERE organization_id = $1 AND visitor_id = $2 LIMIT $3)`,
      params,
    );
    return result.rowCount ?? 0;
  }
  if (target.table === 'visitor_events') {
    const result = await sql.query(
      `DELETE FROM visitor_events WHERE id IN (
         SELECT id FROM visitor_events WHERE organization_id = $1 AND visitor_id = $2 LIMIT $3)`,
      params,
    );
    return result.rowCount ?? 0;
  }
  const { rows } = await sql.query<{ id: string; bytes: number | string }>(
    `SELECT id, octet_length(body) + octet_length(author_name) AS bytes
       FROM notes WHERE organization_id = $1 AND visitor_id = $2 LIMIT $3`,
    params,
  );
  if (rows.length === 0) return 0;
  const batch = takeWithinBytes(
    rows.map((r) => ({ id: r.id, bytes: Number(r.bytes) })),
    VISITOR_DELETE_TEXT_BYTES,
  );
  const result = await sql.query('DELETE FROM notes WHERE organization_id = $1 AND id = ANY($2::uuid[])', [
    target.orgId,
    batch.map((n) => n.id),
  ]);
  return result.rowCount ?? 0;
}

/** `true` se o visitante ainda tem tag, nota ou evento. */
export async function hasVisitorChildren(sql: SqlClient, target: VisitorTarget): Promise<boolean> {
  const { rows } = await sql.query<{ pending: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM visitor_tags WHERE organization_id = $1 AND visitor_id = $2)
         OR EXISTS (SELECT 1 FROM notes WHERE organization_id = $1 AND visitor_id = $2)
         OR EXISTS (SELECT 1 FROM visitor_events WHERE organization_id = $1 AND visitor_id = $2) AS pending`,
    [target.orgId, target.visitorId],
  );
  return rows[0]?.pending === true;
}

/** Apaga a linha do visitante. Os filhos devem ter saído antes. `false` se ele já não existia. */
export async function deleteVisitorRow(sql: SqlClient, target: VisitorTarget): Promise<boolean> {
  const result = await sql.query('DELETE FROM visitors WHERE id = $1 AND organization_id = $2', [
    target.visitorId,
    target.orgId,
  ]);
  return (result.rowCount ?? 0) > 0;
}
