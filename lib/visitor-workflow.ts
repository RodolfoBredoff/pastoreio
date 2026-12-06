/**
 * Módulo Visitantes: workflow (kanban) customizável por organização.
 * Regras de negócio e escopo de acesso. As rotas de API só fazem a ponte HTTP.
 */
import { query, queryOne, queryMany, transaction } from '@/lib/db/postgres';
import { canConfigureVisitorWorkflows } from '@/lib/auth/permissions';

export type StageKind = 'open' | 'done' | 'dropped';
export const STAGE_KINDS: StageKind[] = ['open', 'done', 'dropped'];
export const STAGE_COLORS = ['slate', 'blue', 'green', 'yellow', 'orange', 'red', 'purple', 'pink'] as const;

export interface VisitorActor {
  leaderId: string;
  organizationId: string;
  role: string;
  groupId: string | null;
}

export class VisitorWorkflowError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface WorkflowRow {
  id: string;
  organization_id: string;
  name: string;
  archived_at: string | null;
  created_at: string;
}

export interface StageRow {
  id: string;
  workflow_id: string;
  name: string;
  position: number;
  color: string;
  expected_days: number | null;
  kind: StageKind;
}

export interface CardRow {
  id: string;
  organization_id: string;
  workflow_id: string;
  stage_id: string;
  group_id: string | null;
  group_name?: string | null;
  full_name: string;
  phone: string | null;
  first_visit_date: string;
  invited_by: string | null;
  notes: string | null;
  stage_entered_at: string;
  created_at: string;
  updated_at: string;
}

export interface CardEventRow {
  id: string;
  card_id: string;
  type: 'created' | 'moved' | 'note' | 'edited';
  from_stage_name: string | null;
  to_stage_name: string | null;
  note: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
}

/** Modelo inicial opcional ao criar um workflow. */
export const STARTER_STAGES: Array<{ name: string; color: string; expected_days: number | null; kind: StageKind }> = [
  { name: 'Primeira visita', color: 'blue', expected_days: 3, kind: 'open' },
  { name: 'Contato feito', color: 'yellow', expected_days: 7, kind: 'open' },
  { name: 'Voltou ao grupo', color: 'orange', expected_days: 14, kind: 'open' },
  { name: 'Integrado', color: 'green', expected_days: null, kind: 'done' },
  { name: 'Desistiu', color: 'red', expected_days: null, kind: 'dropped' },
];

// ============================================
// Helpers
// ============================================

function cleanName(value: unknown, label: string, max: number): string {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new VisitorWorkflowError(`${label} é obrigatório`);
  if (name.length > max) throw new VisitorWorkflowError(`${label} deve ter no máximo ${max} caracteres`);
  return name;
}

function optionalText(value: unknown, max: number, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new VisitorWorkflowError(`${label} inválido`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) throw new VisitorWorkflowError(`${label} deve ter no máximo ${max} caracteres`);
  return text;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
}

function requireConfigure(actor: VisitorActor) {
  if (!canConfigureVisitorWorkflows(actor.role)) {
    throw new VisitorWorkflowError('Apenas o coordenador pode configurar os workflows', 403);
  }
}

function canSeeAll(actor: VisitorActor): boolean {
  return canConfigureVisitorWorkflows(actor.role);
}

async function loadWorkflow(actor: VisitorActor, workflowId: string): Promise<WorkflowRow> {
  if (!isUuid(workflowId)) throw new VisitorWorkflowError('Workflow não encontrado', 404);
  const wf = await queryOne<WorkflowRow>(
    `SELECT id, organization_id, name, archived_at, created_at FROM visitor_workflows
     WHERE id = $1 AND organization_id = $2`,
    [workflowId, actor.organizationId]
  );
  if (!wf) throw new VisitorWorkflowError('Workflow não encontrado', 404);
  return wf;
}

async function loadStage(actor: VisitorActor, workflowId: string, stageId: string): Promise<StageRow> {
  await loadWorkflow(actor, workflowId);
  if (!isUuid(stageId)) throw new VisitorWorkflowError('Etapa não encontrada', 404);
  const stage = await queryOne<StageRow>(
    `SELECT id, workflow_id, name, position, color, expected_days, kind
     FROM visitor_workflow_stages WHERE id = $1 AND workflow_id = $2`,
    [stageId, workflowId]
  );
  if (!stage) throw new VisitorWorkflowError('Etapa não encontrada', 404);
  return stage;
}

/** Carrega o card respeitando o escopo: líder/secretário só enxergam cards do próprio grupo. */
async function loadCard(actor: VisitorActor, cardId: string): Promise<CardRow> {
  if (!isUuid(cardId)) throw new VisitorWorkflowError('Visitante não encontrado', 404);
  const card = await queryOne<CardRow>(
    `SELECT c.id, c.organization_id, c.workflow_id, c.stage_id, c.group_id, g.name AS group_name,
            c.full_name, c.phone, c.first_visit_date::text AS first_visit_date, c.invited_by, c.notes,
            c.stage_entered_at, c.created_at, c.updated_at
     FROM visitor_workflow_cards c
     LEFT JOIN groups g ON g.id = c.group_id
     WHERE c.id = $1 AND c.organization_id = $2`,
    [cardId, actor.organizationId]
  );
  if (!card) throw new VisitorWorkflowError('Visitante não encontrado', 404);
  if (!canSeeAll(actor) && (!actor.groupId || card.group_id !== actor.groupId)) {
    throw new VisitorWorkflowError('Visitante não encontrado', 404);
  }
  return card;
}

async function resolveCardGroup(actor: VisitorActor, requested: unknown): Promise<string | null> {
  if (!canSeeAll(actor)) {
    if (!actor.groupId) throw new VisitorWorkflowError('Seu usuário não está vinculado a um grupo', 403);
    return actor.groupId;
  }
  if (requested === undefined || requested === null || requested === '') return null;
  if (!isUuid(requested)) throw new VisitorWorkflowError('Grupo inválido');
  const group = await queryOne<{ id: string }>(
    `SELECT id FROM groups WHERE id = $1 AND organization_id = $2`,
    [requested, actor.organizationId]
  );
  if (!group) throw new VisitorWorkflowError('Grupo não encontrado nesta organização');
  return group.id;
}

function parseDate(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new VisitorWorkflowError('Data da primeira visita inválida');
  }
  return value;
}

function parseExpectedDays(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 365) {
    throw new VisitorWorkflowError('Prazo esperado deve ser um número inteiro entre 1 e 365 dias');
  }
  return n;
}

function parseKind(value: unknown): StageKind {
  if (value === undefined || value === null || value === '') return 'open';
  if (typeof value !== 'string' || !STAGE_KINDS.includes(value as StageKind)) {
    throw new VisitorWorkflowError('Tipo de etapa inválido');
  }
  return value as StageKind;
}

function parseColor(value: unknown): string {
  if (value === undefined || value === null || value === '') return 'slate';
  if (typeof value !== 'string' || !(STAGE_COLORS as readonly string[]).includes(value)) {
    throw new VisitorWorkflowError('Cor inválida');
  }
  return value;
}

// ============================================
// Workflows
// ============================================

export async function listWorkflows(actor: VisitorActor) {
  const rows = await queryMany<WorkflowRow & { stage_count: number; card_count: number }>(
    `SELECT w.id, w.organization_id, w.name, w.archived_at, w.created_at,
            (SELECT COUNT(*)::int FROM visitor_workflow_stages s WHERE s.workflow_id = w.id) AS stage_count,
            (SELECT COUNT(*)::int FROM visitor_workflow_cards c
              WHERE c.workflow_id = w.id AND ($2::boolean OR c.group_id = $3)) AS card_count
     FROM visitor_workflows w
     WHERE w.organization_id = $1 AND w.archived_at IS NULL
     ORDER BY w.created_at ASC`,
    [actor.organizationId, canSeeAll(actor), actor.groupId]
  );
  return rows;
}

export async function createWorkflow(actor: VisitorActor, input: { name: unknown; useTemplate?: boolean }) {
  requireConfigure(actor);
  const name = cleanName(input.name, 'Nome do workflow', 100);
  try {
    return await transaction(async (client) => {
      const created = await client.query<WorkflowRow>(
        `INSERT INTO visitor_workflows (organization_id, name, created_by)
         VALUES ($1, $2, $3)
         RETURNING id, organization_id, name, archived_at, created_at`,
        [actor.organizationId, name, actor.leaderId]
      );
      const workflow = created.rows[0];
      if (input.useTemplate) {
        for (let i = 0; i < STARTER_STAGES.length; i++) {
          const s = STARTER_STAGES[i];
          await client.query(
            `INSERT INTO visitor_workflow_stages (workflow_id, name, position, color, expected_days, kind)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [workflow.id, s.name, i, s.color, s.expected_days, s.kind]
          );
        }
      }
      return workflow;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new VisitorWorkflowError('Já existe um workflow com este nome');
    throw error;
  }
}

export async function renameWorkflow(actor: VisitorActor, workflowId: string, name: unknown) {
  requireConfigure(actor);
  await loadWorkflow(actor, workflowId);
  const clean = cleanName(name, 'Nome do workflow', 100);
  try {
    await query(`UPDATE visitor_workflows SET name = $1 WHERE id = $2`, [clean, workflowId]);
  } catch (error) {
    if (isUniqueViolation(error)) throw new VisitorWorkflowError('Já existe um workflow com este nome');
    throw error;
  }
  return loadWorkflow(actor, workflowId);
}

/** Workflow com cards só pode ser arquivado; sem cards, é excluído de vez. */
export async function removeWorkflow(actor: VisitorActor, workflowId: string): Promise<'deleted' | 'archived'> {
  requireConfigure(actor);
  await loadWorkflow(actor, workflowId);
  const { count } = (await queryOne<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM visitor_workflow_cards WHERE workflow_id = $1`,
    [workflowId]
  ))!;
  if (count > 0) {
    await query(`UPDATE visitor_workflows SET archived_at = NOW() WHERE id = $1`, [workflowId]);
    return 'archived';
  }
  await query(`DELETE FROM visitor_workflows WHERE id = $1`, [workflowId]);
  return 'deleted';
}

// ============================================
// Etapas
// ============================================

export async function addStage(
  actor: VisitorActor,
  workflowId: string,
  input: { name: unknown; color?: unknown; expected_days?: unknown; kind?: unknown }
) {
  requireConfigure(actor);
  await loadWorkflow(actor, workflowId);
  const name = cleanName(input.name, 'Nome da etapa', 60);
  const color = parseColor(input.color);
  const expected = parseExpectedDays(input.expected_days);
  const kind = parseKind(input.kind);
  try {
    const row = await queryOne<StageRow>(
      `INSERT INTO visitor_workflow_stages (workflow_id, name, position, color, expected_days, kind)
       VALUES ($1, $2, COALESCE((SELECT MAX(position) + 1 FROM visitor_workflow_stages WHERE workflow_id = $1), 0), $3, $4, $5)
       RETURNING id, workflow_id, name, position, color, expected_days, kind`,
      [workflowId, name, color, expected, kind]
    );
    return row!;
  } catch (error) {
    if (isUniqueViolation(error)) throw new VisitorWorkflowError('Já existe uma etapa com este nome');
    throw error;
  }
}

export async function updateStage(
  actor: VisitorActor,
  workflowId: string,
  stageId: string,
  input: { name?: unknown; color?: unknown; expected_days?: unknown; kind?: unknown }
) {
  requireConfigure(actor);
  const current = await loadStage(actor, workflowId, stageId);
  const name = input.name !== undefined ? cleanName(input.name, 'Nome da etapa', 60) : current.name;
  const color = input.color !== undefined ? parseColor(input.color) : current.color;
  const expected = input.expected_days !== undefined ? parseExpectedDays(input.expected_days) : current.expected_days;
  const kind = input.kind !== undefined ? parseKind(input.kind) : current.kind;
  try {
    const row = await queryOne<StageRow>(
      `UPDATE visitor_workflow_stages SET name = $1, color = $2, expected_days = $3, kind = $4
       WHERE id = $5
       RETURNING id, workflow_id, name, position, color, expected_days, kind`,
      [name, color, expected, kind, stageId]
    );
    return row!;
  } catch (error) {
    if (isUniqueViolation(error)) throw new VisitorWorkflowError('Já existe uma etapa com este nome');
    throw error;
  }
}

/** Etapa com cards só pode ser excluída informando para qual etapa mover os cards. */
export async function deleteStage(actor: VisitorActor, workflowId: string, stageId: string, moveTo?: string | null) {
  requireConfigure(actor);
  const stage = await loadStage(actor, workflowId, stageId);
  await transaction(async (client) => {
    const { rows } = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM visitor_workflow_cards WHERE stage_id = $1`,
      [stageId]
    );
    const count = rows[0].count;
    if (count > 0) {
      if (!moveTo) {
        throw new VisitorWorkflowError(
          `Esta etapa tem ${count} visitante(s). Escolha para qual etapa movê-los antes de excluir.`,
          409
        );
      }
      if (moveTo === stageId) throw new VisitorWorkflowError('Escolha outra etapa de destino');
      if (!isUuid(moveTo)) throw new VisitorWorkflowError('Etapa de destino inválida');
      const target = await client.query<StageRow>(
        `SELECT id, name FROM visitor_workflow_stages WHERE id = $1 AND workflow_id = $2`,
        [moveTo, workflowId]
      );
      if (target.rows.length === 0) throw new VisitorWorkflowError('Etapa de destino inválida');
      const moved = await client.query<{ id: string }>(
        `UPDATE visitor_workflow_cards SET stage_id = $1, stage_entered_at = NOW(), updated_at = NOW()
         WHERE stage_id = $2 RETURNING id`,
        [moveTo, stageId]
      );
      for (const card of moved.rows) {
        await client.query(
          `INSERT INTO visitor_workflow_card_events
             (card_id, type, from_stage_id, to_stage_id, from_stage_name, to_stage_name, created_by)
           VALUES ($1, 'moved', $2, $3, $4, $5, $6)`,
          [card.id, stageId, moveTo, stage.name, target.rows[0].name, actor.leaderId]
        );
      }
    }
    await client.query(`DELETE FROM visitor_workflow_stages WHERE id = $1`, [stageId]);
    // Recompacta as posições
    await client.query(
      `UPDATE visitor_workflow_stages s SET position = r.rn
       FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY position, created_at) - 1 AS rn
             FROM visitor_workflow_stages WHERE workflow_id = $1) r
       WHERE s.id = r.id`,
      [workflowId]
    );
  });
}

export async function reorderStages(actor: VisitorActor, workflowId: string, orderedIds: unknown) {
  requireConfigure(actor);
  await loadWorkflow(actor, workflowId);
  if (!Array.isArray(orderedIds) || orderedIds.some((id) => typeof id !== 'string')) {
    throw new VisitorWorkflowError('Ordem inválida');
  }
  const existing = await queryMany<{ id: string }>(
    `SELECT id FROM visitor_workflow_stages WHERE workflow_id = $1`,
    [workflowId]
  );
  const ids = orderedIds as string[];
  const sameSet =
    ids.length === existing.length &&
    new Set(ids).size === ids.length &&
    existing.every((e) => ids.includes(e.id));
  if (!sameSet) throw new VisitorWorkflowError('A ordem deve conter todas as etapas do workflow, sem repetição');
  await transaction(async (client) => {
    for (let i = 0; i < ids.length; i++) {
      await client.query(`UPDATE visitor_workflow_stages SET position = $1 WHERE id = $2`, [i, ids[i]]);
    }
  });
}

// ============================================
// Quadro e cards
// ============================================

export async function getBoard(actor: VisitorActor, workflowId: string) {
  const workflow = await loadWorkflow(actor, workflowId);
  const stages = await queryMany<StageRow>(
    `SELECT id, workflow_id, name, position, color, expected_days, kind
     FROM visitor_workflow_stages WHERE workflow_id = $1 ORDER BY position ASC, created_at ASC`,
    [workflowId]
  );
  const cards = await queryMany<CardRow>(
    `SELECT c.id, c.organization_id, c.workflow_id, c.stage_id, c.group_id, g.name AS group_name,
            c.full_name, c.phone, c.first_visit_date::text AS first_visit_date, c.invited_by, c.notes,
            c.stage_entered_at, c.created_at, c.updated_at
     FROM visitor_workflow_cards c
     LEFT JOIN groups g ON g.id = c.group_id
     WHERE c.workflow_id = $1 AND c.organization_id = $2 AND ($3::boolean OR c.group_id = $4)
     ORDER BY c.stage_entered_at ASC`,
    [workflowId, actor.organizationId, canSeeAll(actor), actor.groupId]
  );
  return { workflow, stages, cards, canConfigure: canSeeAll(actor) };
}

export async function createCard(
  actor: VisitorActor,
  workflowId: string,
  input: {
    full_name: unknown;
    phone?: unknown;
    first_visit_date?: unknown;
    invited_by?: unknown;
    notes?: unknown;
    group_id?: unknown;
    stage_id?: unknown;
  }
) {
  const workflow = await loadWorkflow(actor, workflowId);
  if (workflow.archived_at) throw new VisitorWorkflowError('Este workflow está arquivado');
  const fullName = cleanName(input.full_name, 'Nome', 255);
  const phone = optionalText(input.phone, 20, 'Telefone');
  const invitedBy = optionalText(input.invited_by, 255, 'Convidado por');
  const notes = optionalText(input.notes, 2000, 'Observações');
  const firstVisit = parseDate(input.first_visit_date);
  const groupId = await resolveCardGroup(actor, input.group_id);

  let stage: StageRow | null;
  if (input.stage_id) {
    if (!isUuid(input.stage_id)) throw new VisitorWorkflowError('Etapa inválida');
    stage = await queryOne<StageRow>(
      `SELECT id, workflow_id, name, position, color, expected_days, kind
       FROM visitor_workflow_stages WHERE id = $1 AND workflow_id = $2`,
      [input.stage_id, workflowId]
    );
    if (!stage) throw new VisitorWorkflowError('Etapa inválida');
  } else {
    stage = await queryOne<StageRow>(
      `SELECT id, workflow_id, name, position, color, expected_days, kind
       FROM visitor_workflow_stages WHERE workflow_id = $1 ORDER BY position ASC, created_at ASC LIMIT 1`,
      [workflowId]
    );
    if (!stage) throw new VisitorWorkflowError('Este workflow ainda não tem etapas. Peça ao coordenador para configurá-lo.');
  }

  return transaction(async (client) => {
    const res = await client.query<{ id: string }>(
      `INSERT INTO visitor_workflow_cards
         (organization_id, workflow_id, stage_id, group_id, full_name, phone, first_visit_date, invited_by, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::date, CURRENT_DATE), $8, $9, $10)
       RETURNING id`,
      [actor.organizationId, workflowId, stage!.id, groupId, fullName, phone, firstVisit, invitedBy, notes, actor.leaderId]
    );
    const cardId = res.rows[0].id;
    await client.query(
      `INSERT INTO visitor_workflow_card_events (card_id, type, to_stage_id, to_stage_name, created_by)
       VALUES ($1, 'created', $2, $3, $4)`,
      [cardId, stage!.id, stage!.name, actor.leaderId]
    );
    return cardId;
  }).then((id) => loadCard(actor, id));
}

export async function updateCard(
  actor: VisitorActor,
  cardId: string,
  input: {
    full_name?: unknown;
    phone?: unknown;
    first_visit_date?: unknown;
    invited_by?: unknown;
    notes?: unknown;
    group_id?: unknown;
  }
) {
  const card = await loadCard(actor, cardId);
  const fullName = input.full_name !== undefined ? cleanName(input.full_name, 'Nome', 255) : card.full_name;
  const phone = input.phone !== undefined ? optionalText(input.phone, 20, 'Telefone') : card.phone;
  const invitedBy = input.invited_by !== undefined ? optionalText(input.invited_by, 255, 'Convidado por') : card.invited_by;
  const notes = input.notes !== undefined ? optionalText(input.notes, 2000, 'Observações') : card.notes;
  const firstVisit = input.first_visit_date !== undefined ? parseDate(input.first_visit_date) : card.first_visit_date;
  // Líder/secretário não mudam o grupo do card; só o coordenador.
  const groupId = input.group_id !== undefined && canSeeAll(actor)
    ? await resolveCardGroup(actor, input.group_id)
    : card.group_id;

  await transaction(async (client) => {
    await client.query(
      `UPDATE visitor_workflow_cards
       SET full_name = $1, phone = $2, first_visit_date = COALESCE($3::date, first_visit_date),
           invited_by = $4, notes = $5, group_id = $6, updated_at = NOW()
       WHERE id = $7`,
      [fullName, phone, firstVisit, invitedBy, notes, groupId, cardId]
    );
    await client.query(
      `INSERT INTO visitor_workflow_card_events (card_id, type, created_by) VALUES ($1, 'edited', $2)`,
      [cardId, actor.leaderId]
    );
  });
  return loadCard(actor, cardId);
}

export async function moveCard(actor: VisitorActor, cardId: string, toStageId: unknown) {
  const card = await loadCard(actor, cardId);
  if (!isUuid(toStageId)) throw new VisitorWorkflowError('Etapa de destino inválida');
  if (toStageId === card.stage_id) return card;
  const stages = await queryMany<{ id: string; name: string }>(
    `SELECT id, name FROM visitor_workflow_stages WHERE workflow_id = $1 AND id IN ($2, $3)`,
    [card.workflow_id, card.stage_id, toStageId]
  );
  const from = stages.find((s) => s.id === card.stage_id);
  const to = stages.find((s) => s.id === toStageId);
  if (!to) throw new VisitorWorkflowError('Etapa de destino inválida');

  await transaction(async (client) => {
    await client.query(
      `UPDATE visitor_workflow_cards SET stage_id = $1, stage_entered_at = NOW(), updated_at = NOW() WHERE id = $2`,
      [toStageId, cardId]
    );
    await client.query(
      `INSERT INTO visitor_workflow_card_events
         (card_id, type, from_stage_id, to_stage_id, from_stage_name, to_stage_name, created_by)
       VALUES ($1, 'moved', $2, $3, $4, $5, $6)`,
      [cardId, card.stage_id, toStageId, from?.name ?? null, to.name, actor.leaderId]
    );
  });
  return loadCard(actor, cardId);
}

export async function addCardNote(actor: VisitorActor, cardId: string, note: unknown) {
  await loadCard(actor, cardId);
  const text = optionalText(note, 2000, 'Anotação');
  if (!text) throw new VisitorWorkflowError('Anotação é obrigatória');
  await query(
    `INSERT INTO visitor_workflow_card_events (card_id, type, note, created_by) VALUES ($1, 'note', $2, $3)`,
    [cardId, text, actor.leaderId]
  );
}

export async function getCardDetail(actor: VisitorActor, cardId: string) {
  const card = await loadCard(actor, cardId);
  const events = await queryMany<CardEventRow>(
    `SELECT e.id, e.card_id, e.type, e.from_stage_name, e.to_stage_name, e.note, e.created_by,
            l.full_name AS created_by_name, e.created_at
     FROM visitor_workflow_card_events e
     LEFT JOIN leaders l ON l.id = e.created_by
     WHERE e.card_id = $1
     ORDER BY e.created_at DESC, e.id DESC`,
    [cardId]
  );
  return { card, events };
}

/** Excluir cards: quem pode ver o card e tem permissão de excluir (líder/coordenador). */
export async function deleteCard(actor: VisitorActor, cardId: string) {
  if (actor.role === 'secretary') {
    throw new VisitorWorkflowError('Você não tem permissão para executar esta ação.', 403);
  }
  await loadCard(actor, cardId);
  await query(`DELETE FROM visitor_workflow_cards WHERE id = $1`, [cardId]);
}
