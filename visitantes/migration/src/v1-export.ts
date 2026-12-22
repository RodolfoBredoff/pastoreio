// Formato do export da v1 (Ferramenta_Migração, tarefa 21.1). Produzido por export-v1.sql,
// enviado ao S3 por export-v1.sh e lido por map-v1.ts e run.ts (tarefas 21.2 e 21.4).
//
// Cada campo diz de qual coluna da v1 vem. Os `id` são os ids da v1 e viram `legacy_id` no destino.
// Formatos:
// - Data e hora: ISO 8601 em UTC com microssegundos, `AAAA-MM-DDTHH:MM:SS.ffffffZ`. Os
//   microssegundos são os do Postgres; mantenha a string ao gravar para não perder precisão
//   (um `Date` do JavaScript só guarda milissegundos).
// - Data sem hora: `AAAA-MM-DD`.
// - Campos ausentes na v1 chegam como `null`, nunca omitidos.
// - Listas em ordem estável (ver export-v1.sql), então o mesmo banco gera o mesmo arquivo, salvo
//   `exportedAt`.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

export const V1_EXPORT_SCHEMA_VERSION = 1;

/** leaders.role (CHECK de 006_coordinator_role.sql). */
export type V1Role = 'coordinator' | 'leader' | 'secretary';
/** visitor_workflow_stages.kind. */
export type V1StageKind = 'open' | 'done' | 'dropped';
/** visitor_workflow_card_events.type. */
export type V1EventType = 'created' | 'moved' | 'note' | 'edited';

/** Banco de origem e garantias da transação em que o export foi lido. */
export interface V1Source {
  system: 'pastoreio';
  /** current_database() */
  database: string;
  /** current_setting('server_version') */
  serverVersion: string;
  /** current_setting('transaction_read_only'): o export só é aceito se veio de transação somente leitura (Req. 14.8). */
  transactionReadOnly: true;
  /** current_setting('transaction_isolation'): um snapshot só para todas as listas. */
  transactionIsolation: 'repeatable read';
}

/** Contagens na origem, para o relatório origem × destino (Req. 14.6). Iguais aos tamanhos das listas. */
export interface V1Counts {
  organizations: number;
  users: number;
  workflows: number;
  stages: number;
  visitors: number;
  events: number;
  usersByRole: { coordinator: number; leader: number; secretary: number };
  eventsByType: { created: number; moved: number; note: number; edited: number };
}

/** Organização com pelo menos um workflow ou card da v1. Origem: `organizations`. */
export interface V1Organization {
  /** organizations.id */
  id: string;
  /** organizations.name */
  name: string;
  /** organizations.created_at (a coluna aceita NULL) */
  createdAt: string | null;
}

/**
 * Pessoa do Pastoreio envolvida na v1. Origem: `leaders` (leaders.id = users.id).
 * Entram todos os coordenadores das organizações exportadas e todo líder, secretário ou coordenador
 * que aparece como `created_by` em workflow, card ou evento. Sem senha, telefone ou grupo.
 * `organizationId` é o do líder; num caso raro de líder trocado de organização ele pode não estar em
 * `organizations`.
 */
export interface V1User {
  /** leaders.id */
  id: string;
  /** leaders.organization_id */
  organizationId: string;
  /** leaders.full_name */
  name: string;
  /** leaders.email (único na v1; o e-mail de login em users.email é o mesmo) */
  email: string;
  /** leaders.role */
  role: V1Role;
}

/** Workflow da v1, inclusive arquivado. Origem: `visitor_workflows`. */
export interface V1Workflow {
  /** visitor_workflows.id */
  id: string;
  /** visitor_workflows.organization_id */
  organizationId: string;
  /** visitor_workflows.name */
  name: string;
  /** visitor_workflows.archived_at */
  archivedAt: string | null;
  /** visitor_workflows.created_by (NULL se o líder foi removido) */
  createdBy: string | null;
  /** visitor_workflows.created_at */
  createdAt: string;
}

/** Etapa (coluna do quadro). Origem: `visitor_workflow_stages`. */
export interface V1Stage {
  /** visitor_workflow_stages.id */
  id: string;
  /** visitor_workflow_stages.workflow_id */
  workflowId: string;
  /** visitor_workflow_stages.name */
  name: string;
  /** visitor_workflow_stages.position (0 = primeira coluna) */
  position: number;
  /** visitor_workflow_stages.color (slate, blue, green, yellow, orange, red, purple, pink) */
  color: string;
  /** visitor_workflow_stages.expected_days (a v1 só exige > 0 no banco; a API limitava a 1..365) */
  expectedDays: number | null;
  /** visitor_workflow_stages.kind */
  kind: V1StageKind;
  /** visitor_workflow_stages.created_at */
  createdAt: string;
}

/** Visitante (card do quadro). Origem: `visitor_workflow_cards`. */
export interface V1Visitor {
  /** visitor_workflow_cards.id */
  id: string;
  /** visitor_workflow_cards.organization_id */
  organizationId: string;
  /** visitor_workflow_cards.workflow_id */
  workflowId: string;
  /** visitor_workflow_cards.stage_id (etapa atual) */
  stageId: string;
  /** visitor_workflow_cards.group_id (pequeno grupo do Pastoreio; o sistema novo não tem grupos) */
  groupId: string | null;
  /** visitor_workflow_cards.full_name */
  fullName: string;
  /** visitor_workflow_cards.phone (texto livre na v1, até 20 caracteres) */
  phone: string | null;
  /** visitor_workflow_cards.first_visit_date, AAAA-MM-DD */
  firstVisitDate: string;
  /** visitor_workflow_cards.invited_by ("Convidado por") */
  invitedBy: string | null;
  /** visitor_workflow_cards.notes (observações) */
  notes: string | null;
  /** visitor_workflow_cards.stage_entered_at (entrada na etapa atual, Req. 14.5) */
  stageEnteredAt: string;
  /** visitor_workflow_cards.created_by (define o Responsável, Req. 14.4) */
  createdBy: string | null;
  /** visitor_workflow_cards.created_at */
  createdAt: string;
  /** visitor_workflow_cards.updated_at */
  updatedAt: string;
}

/**
 * Evento do histórico. Origem: `visitor_workflow_card_events`. Eventos `note` viram notas no destino;
 * os outros viram eventos. `fromStageId`/`toStageId` não têm chave estrangeira na v1: podem apontar
 * para uma etapa já excluída (os nomes ficam guardados em `fromStageName`/`toStageName`).
 */
export interface V1Event {
  /** visitor_workflow_card_events.id */
  id: string;
  /** visitor_workflow_card_events.card_id */
  visitorId: string;
  /** visitor_workflow_card_events.type */
  type: V1EventType;
  /** visitor_workflow_card_events.from_stage_id (só em `moved`) */
  fromStageId: string | null;
  /** visitor_workflow_card_events.to_stage_id (`created` e `moved`) */
  toStageId: string | null;
  /** visitor_workflow_card_events.from_stage_name */
  fromStageName: string | null;
  /** visitor_workflow_card_events.to_stage_name */
  toStageName: string | null;
  /** visitor_workflow_card_events.note (texto da anotação, só em `note`) */
  note: string | null;
  /** visitor_workflow_card_events.created_by (ator; NULL se o líder foi removido) */
  createdBy: string | null;
  /** visitor_workflow_card_events.created_at */
  createdAt: string;
}

/** Documento completo gerado por export-v1.sql. */
export interface V1Export {
  schemaVersion: 1;
  /** now() da transação do export, em UTC */
  exportedAt: string;
  source: V1Source;
  counts: V1Counts;
  organizations: V1Organization[];
  users: V1User[];
  workflows: V1Workflow[];
  stages: V1Stage[];
  visitors: V1Visitor[];
  events: V1Event[];
}

// ---------------------------------------------------------------------------
// Esquema zod: formato exato (objetos estritos) mais a integridade entre as listas
// ---------------------------------------------------------------------------

const id = z.guid();
const timestamp = z.iso.datetime({ precision: 6 });
const date = z.iso.date();
const count = z.int().nonnegative();

const organizationSchema = z.strictObject({
  id,
  name: z.string(),
  createdAt: timestamp.nullable(),
});

const userSchema = z.strictObject({
  id,
  organizationId: id,
  name: z.string(),
  email: z.string(),
  role: z.enum(['coordinator', 'leader', 'secretary']),
});

const workflowSchema = z.strictObject({
  id,
  organizationId: id,
  name: z.string(),
  archivedAt: timestamp.nullable(),
  createdBy: id.nullable(),
  createdAt: timestamp,
});

const stageSchema = z.strictObject({
  id,
  workflowId: id,
  name: z.string(),
  position: z.int(),
  color: z.string(),
  expectedDays: z.int().nullable(),
  kind: z.enum(['open', 'done', 'dropped']),
  createdAt: timestamp,
});

const visitorSchema = z.strictObject({
  id,
  organizationId: id,
  workflowId: id,
  stageId: id,
  groupId: id.nullable(),
  fullName: z.string(),
  phone: z.string().nullable(),
  firstVisitDate: date,
  invitedBy: z.string().nullable(),
  notes: z.string().nullable(),
  stageEnteredAt: timestamp,
  createdBy: id.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

const eventSchema = z.strictObject({
  id,
  visitorId: id,
  type: z.enum(['created', 'moved', 'note', 'edited']),
  fromStageId: id.nullable(),
  toStageId: id.nullable(),
  fromStageName: z.string().nullable(),
  toStageName: z.string().nullable(),
  note: z.string().nullable(),
  createdBy: id.nullable(),
  createdAt: timestamp,
});

const countsSchema = z.strictObject({
  organizations: count,
  users: count,
  workflows: count,
  stages: count,
  visitors: count,
  events: count,
  usersByRole: z.strictObject({ coordinator: count, leader: count, secretary: count }),
  eventsByType: z.strictObject({ created: count, moved: count, note: count, edited: count }),
});

const sourceSchema = z.strictObject({
  system: z.literal('pastoreio'),
  database: z.string(),
  serverVersion: z.string(),
  transactionReadOnly: z.literal(true),
  transactionIsolation: z.literal('repeatable read'),
});

const shapeSchema = z.strictObject({
  schemaVersion: z.literal(V1_EXPORT_SCHEMA_VERSION),
  exportedAt: timestamp,
  source: sourceSchema,
  counts: countsSchema,
  organizations: z.array(organizationSchema),
  users: z.array(userSchema),
  workflows: z.array(workflowSchema),
  stages: z.array(stageSchema),
  visitors: z.array(visitorSchema),
  events: z.array(eventSchema),
});

type Issue = { path: (string | number)[]; message: string };

/**
 * Integridade que a v1 garante por chave estrangeira ou pela aplicação. Se falhar, o arquivo foi
 * truncado ou alterado, ou o banco tem dados que o mapeamento não sabe tratar: melhor parar no load.
 */
export function integrityIssues(data: z.infer<typeof shapeSchema>): Issue[] {
  const issues: Issue[] = [];
  const add = (path: Issue['path'], message: string) => issues.push({ path, message });

  const collections = ['organizations', 'users', 'workflows', 'stages', 'visitors', 'events'] as const;
  for (const name of collections) {
    if (data.counts[name] !== data[name].length) {
      add(['counts', name], `contagem ${data.counts[name]} diferente da lista (${data[name].length})`);
    }
    const seen = new Set<string>();
    data[name].forEach((row, i) => {
      if (seen.has(row.id)) add([name, i, 'id'], `id repetido: ${row.id}`);
      seen.add(row.id);
    });
  }
  for (const role of ['coordinator', 'leader', 'secretary'] as const) {
    const n = data.users.filter((u) => u.role === role).length;
    if (data.counts.usersByRole[role] !== n) add(['counts', 'usersByRole', role], `contagem diferente da lista (${n})`);
  }
  for (const type of ['created', 'moved', 'note', 'edited'] as const) {
    const n = data.events.filter((e) => e.type === type).length;
    if (data.counts.eventsByType[type] !== n) add(['counts', 'eventsByType', type], `contagem diferente da lista (${n})`);
  }

  const orgs = new Set(data.organizations.map((o) => o.id));
  const users = new Set(data.users.map((u) => u.id));
  const workflows = new Map(data.workflows.map((w) => [w.id, w]));
  const stages = new Map(data.stages.map((s) => [s.id, s]));
  const visitors = new Set(data.visitors.map((v) => v.id));
  const actor = (path: Issue['path'], createdBy: string | null) => {
    if (createdBy !== null && !users.has(createdBy)) add(path, `created_by ${createdBy} não está em users`);
  };

  data.workflows.forEach((w, i) => {
    if (!orgs.has(w.organizationId)) add(['workflows', i, 'organizationId'], `organização ${w.organizationId} não exportada`);
    actor(['workflows', i, 'createdBy'], w.createdBy);
  });
  data.stages.forEach((s, i) => {
    if (!workflows.has(s.workflowId)) add(['stages', i, 'workflowId'], `workflow ${s.workflowId} não exportado`);
  });
  data.visitors.forEach((v, i) => {
    const wf = workflows.get(v.workflowId);
    const stage = stages.get(v.stageId);
    if (!orgs.has(v.organizationId)) add(['visitors', i, 'organizationId'], `organização ${v.organizationId} não exportada`);
    if (!wf) add(['visitors', i, 'workflowId'], `workflow ${v.workflowId} não exportado`);
    else if (wf.organizationId !== v.organizationId) add(['visitors', i, 'organizationId'], 'organização diferente da do workflow');
    if (!stage) add(['visitors', i, 'stageId'], `etapa ${v.stageId} não exportada`);
    else if (stage.workflowId !== v.workflowId) add(['visitors', i, 'stageId'], 'etapa de outro workflow');
    actor(['visitors', i, 'createdBy'], v.createdBy);
  });
  data.events.forEach((e, i) => {
    if (!visitors.has(e.visitorId)) add(['events', i, 'visitorId'], `visitante ${e.visitorId} não exportado`);
    actor(['events', i, 'createdBy'], e.createdBy);
  });
  return issues;
}

/** Esquema completo do arquivo de export: formato e integridade. */
export const v1ExportSchema = shapeSchema.superRefine((data, ctx) => {
  for (const issue of integrityIssues(data)) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
});

export class V1ExportError extends Error {
  override name = 'V1ExportError';
}

/** Valida um export já lido (objeto vindo do JSON). Lança V1ExportError com a lista de problemas. */
export function parseV1Export(input: unknown): V1Export {
  const result = v1ExportSchema.safeParse(input);
  if (!result.success) throw new V1ExportError(`Export da v1 inválido:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export type LoadedV1Export = {
  data: V1Export;
  /** SHA-256 do arquivo em hexadecimal (o mesmo que export-v1.sh imprime) */
  sha256: string;
  bytes: number;
};

/**
 * Lê e valida o arquivo baixado do S3. Se `expectedSha256` vier (o valor impresso por export-v1.sh),
 * confere antes de interpretar o conteúdo.
 */
export async function readV1Export(path: string, expectedSha256?: string): Promise<LoadedV1Export> {
  const raw = await readFile(path);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  if (expectedSha256 !== undefined && sha256 !== expectedSha256.trim().toLowerCase()) {
    throw new V1ExportError(`SHA-256 do arquivo (${sha256}) diferente do esperado (${expectedSha256})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    throw new V1ExportError(`Export da v1 não é JSON válido: ${(error as Error).message}`);
  }
  return { data: parseV1Export(json), sha256, bytes: raw.length };
}
