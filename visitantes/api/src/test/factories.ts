// Fábricas de dados para os testes de integração. Gravam direto no banco (use `admin` de
// test/db.ts, que pode inserir em organizations) e devolvem as linhas em camelCase.
//
// As colunas derivadas saem das mesmas funções que a API usa: `name_key` com `nameKey`, `email_key`
// com `emailKey`, nomes com `cleanName`, telefone com `normalizePhone`, o hash da sessão com `hashSessionToken` de
// auth/session.ts e o pepper de teste de test/constants.ts, a senha com `hashPassword` de
// auth/password.ts (com custo baixo, `TEST_SCRYPT_COST`). A organização das linhas filhas vem do
// objeto pai (etapa e visitante herdam a do workflow), para que os dados fiquem coerentes.
//
// Os valores padrão (nomes e e-mails) levam um contador, então várias chamadas no mesmo teste não
// colidem nas UNIQUE.
import { randomUUID } from 'node:crypto';
import type { StageKind } from '@visitantes/shared/types';
import { cleanName, nameKey } from '@visitantes/shared/names';
import { normalizePhone } from '@visitantes/shared/phone';
import type { Role } from '@visitantes/shared/policy';
import type { UserStatus } from '@visitantes/shared/users';
import { todayInSaoPaulo } from '@visitantes/shared/dates';
import { emailKey } from '@visitantes/shared/email';
import { LIMITS } from '@visitantes/shared/validation';
import { WORKFLOW_TEMPLATE_STAGES } from '@visitantes/shared/workflow-template';
import { hashPassword, type ScryptCost } from '../auth/password.ts';
import { generateSessionToken, hashSessionToken, SESSION_COOKIE } from '../auth/session.ts';
import type { SqlClient } from '../db/client.ts';
import { TEST_SECRETS } from './constants.ts';

export type OrgRow = { id: string; name: string };

export type UserRow = {
  id: string;
  organizationId: string;
  name: string;
  email: string;
  emailKey: string;
  phone: string | null;
  role: Role;
  status: UserStatus;
  passwordHash: string | null;
};

export type StageRow = {
  id: string;
  organizationId: string;
  workflowId: string;
  name: string;
  nameKey: string;
  position: number;
  color: string;
  expectedDays: number | null;
  kind: StageKind;
};

export type WorkflowRow = {
  id: string;
  organizationId: string;
  name: string;
  nameKey: string;
  uniqueSlot: string;
  archivedAt: Date | null;
  createdBy: string | null;
  /** Em ordem de `position` (0, 1, 2...). */
  stages: StageRow[];
};

export type TagRow = { id: string; organizationId: string; name: string; nameKey: string; color: string };

export type VisitorRow = {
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
  importId: string | null;
  tagIds: string[];
};

export type SessionRow = {
  id: string;
  userId: string;
  tokenHash: string;
  createdAt: Date;
  lastSeenAt: Date;
  revokedAt: Date | null;
};

/** Sessão gravada mais o token cru, que só existe no cookie do navegador. */
export type TestSession = SessionRow & {
  token: string;
  /** `__Host-vs=<token>`, como o item de `event.cookies` */
  cookie: string;
};

export type StageSpec = {
  name: string;
  kind?: StageKind;
  expectedDays?: number | null;
  color?: string;
};

/**
 * Etapas do modelo inicial (Req. 5.2): a mesma lista que o `POST /api/workflows` grava com
 * `useTemplate` (shared/workflow-template.ts), com cores e prazos.
 */
export const TEMPLATE_STAGES: readonly StageSpec[] = WORKFLOW_TEMPLATE_STAGES;

let seq = 0;
const next = (): number => ++seq;

/** Gera o `password_hash` das fábricas. */
export type PasswordHasher = (password: string) => string | Promise<string>;

/**
 * Custo baixo do scrypt nas fábricas (cerca de 2 ms em vez de 70 ms por usuário). O hash continua
 * real: `verifyPassword` usa o custo gravado nele, então o login com `TEST_PASSWORD` funciona.
 * Para testar o custo de produção, use `setPasswordHasher((p) => hashPassword(p))`.
 */
export const TEST_SCRYPT_COST: ScryptCost = Object.freeze({ logN: 10, r: 8, p: 1 });

const defaultHasher: PasswordHasher = (password) => hashPassword(password, { cost: TEST_SCRYPT_COST });
let passwordHasher: PasswordHasher = defaultHasher;

/** Troca o gerador de `password_hash`. `null` volta ao padrão (`hashPassword` com `TEST_SCRYPT_COST`). */
export function setPasswordHasher(hasher: PasswordHasher | null): void {
  passwordHasher = hasher ?? defaultHasher;
}

function one<R>(rows: R[], what: string): R {
  const row = rows[0];
  if (row === undefined) throw new Error(`fábrica: INSERT de ${what} não devolveu linha`);
  return row;
}

// ---------------------------------------------------------------------------
// Organizações e usuários
// ---------------------------------------------------------------------------

export async function createOrg(sql: SqlClient, input: { name?: string } = {}): Promise<OrgRow> {
  const name = cleanName(input.name ?? `Igreja ${next()}`, 120);
  const { rows } = await sql.query<{ id: string }>('INSERT INTO organizations (name) VALUES ($1) RETURNING id', [name]);
  return { id: one(rows, 'organização').id, name };
}

export type UserInput = {
  org: { id: string };
  role?: Role;
  /** Padrão `active` */
  status?: UserStatus;
  name?: string;
  email?: string;
  phone?: string | null;
  /**
   * Senha em texto, convertida pelo gerador de `setPasswordHasher`. Padrão: `active` e `deactivated` recebem o hash de
   * `TEST_PASSWORD`; `invited` fica sem senha (null), como depois de criar o convite.
   * `null` força a coluna vazia.
   */
  password?: string | null;
};

/** Senha padrão dos usuários ativos das fábricas. */
export const TEST_PASSWORD = 'senha-de-teste-123';

export async function createUser(sql: SqlClient, input: UserInput): Promise<UserRow> {
  const n = next();
  const role = input.role ?? 'acolhedor';
  const status = input.status ?? 'active';
  const name = cleanName(input.name ?? `${role === 'gestor' ? 'Gestor' : 'Acolhedor'} ${n}`, LIMITS.userName);
  const email = (input.email ?? `usuario${n}@teste.local`).trim();
  const phone = input.phone == null ? null : normalizePhone(input.phone);
  const password = input.password === undefined ? (status === 'invited' ? null : TEST_PASSWORD) : input.password;
  const passwordHash = password === null ? null : await passwordHasher(password);
  const { rows } = await sql.query<{ id: string }>(
    `INSERT INTO users (organization_id, name, email, email_key, phone, role, status, password_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [input.org.id, name, email, emailKey(email), phone, role, status, passwordHash],
  );
  return {
    id: one(rows, 'usuário').id,
    organizationId: input.org.id,
    name,
    email,
    emailKey: emailKey(email),
    phone,
    role,
    status,
    passwordHash,
  };
}

// ---------------------------------------------------------------------------
// Workflows, etapas e tags
// ---------------------------------------------------------------------------

export type WorkflowInput = {
  org: { id: string };
  name?: string;
  createdBy?: { id: string } | null;
  /** Padrão: `TEMPLATE_STAGES`. `[]` cria o workflow sem etapas. Posições 0, 1, 2... */
  stages?: readonly StageSpec[];
  /** Arquivado: `archived_at` preenchido e `unique_slot` com o próprio id (Req. 5.12). */
  archived?: boolean;
};

export async function createWorkflow(sql: SqlClient, input: WorkflowInput): Promise<WorkflowRow> {
  const name = cleanName(input.name ?? `Workflow ${next()}`, LIMITS.workflowName);
  const key = nameKey(name);
  const createdBy = input.createdBy?.id ?? null;
  // Id gerado aqui: o arquivado já entra com unique_slot = id, sem passar pelo slot 'active'.
  const id = randomUUID();
  const archivedAt = input.archived === true ? new Date() : null;
  const uniqueSlot = archivedAt === null ? 'active' : id;
  await sql.query(
    `INSERT INTO workflows (id, organization_id, name, name_key, unique_slot, archived_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, input.org.id, name, key, uniqueSlot, archivedAt, createdBy],
  );
  const workflow: WorkflowRow = {
    id,
    organizationId: input.org.id,
    name,
    nameKey: key,
    uniqueSlot,
    archivedAt,
    createdBy,
    stages: [],
  };
  // createStage acrescenta cada etapa em workflow.stages
  for (const spec of input.stages ?? TEMPLATE_STAGES) await createStage(sql, workflow, spec);
  return workflow;
}

/**
 * Etapa no fim do workflow (posição = quantidade atual de etapas), como na Req. 5.4.
 * Também acrescenta a etapa em `workflow.stages`, quando o objeto tem essa lista.
 */
export async function createStage(
  sql: SqlClient,
  workflow: { id: string; organizationId: string; stages?: StageRow[] },
  spec: StageSpec,
): Promise<StageRow> {
  const name = cleanName(spec.name, LIMITS.stageName);
  const key = nameKey(name);
  const kind = spec.kind ?? 'open';
  const expectedDays = spec.expectedDays ?? null;
  const color = spec.color ?? 'slate';
  const { rows } = await sql.query<{ id: string; position: number }>(
    `INSERT INTO stages (organization_id, workflow_id, name, name_key, position, color, expected_days, kind)
     VALUES ($1, $2, $3, $4, (SELECT count(*) FROM stages WHERE workflow_id = $2), $5, $6, $7)
     RETURNING id, position`,
    [workflow.organizationId, workflow.id, name, key, color, expectedDays, kind],
  );
  const row = one(rows, 'etapa');
  const stage: StageRow = {
    id: row.id,
    organizationId: workflow.organizationId,
    workflowId: workflow.id,
    name,
    nameKey: key,
    position: row.position,
    color,
    expectedDays,
    kind,
  };
  workflow.stages?.push(stage);
  return stage;
}

export async function createTag(
  sql: SqlClient,
  input: { org: { id: string }; name?: string; color?: string },
): Promise<TagRow> {
  const name = cleanName(input.name ?? `Tag ${next()}`, LIMITS.tagName);
  const key = nameKey(name);
  const color = input.color ?? 'blue';
  const { rows } = await sql.query<{ id: string }>(
    'INSERT INTO tags (organization_id, name, name_key, color) VALUES ($1, $2, $3, $4) RETURNING id',
    [input.org.id, name, key, color],
  );
  return { id: one(rows, 'tag').id, organizationId: input.org.id, name, nameKey: key, color };
}

// ---------------------------------------------------------------------------
// Visitantes
// ---------------------------------------------------------------------------

export type VisitorInput = {
  workflow: { id: string; organizationId: string; stages: readonly StageRow[] };
  /** Padrão: a primeira etapa do workflow (Req. 6.1). */
  stage?: { id: string };
  /** Padrão: sem Responsável. */
  responsible?: { id: string } | null;
  /** Padrão: o Responsável. */
  createdBy?: { id: string } | null;
  fullName?: string;
  /** Pode vir com máscara; grava só os dígitos. */
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  /** 'AAAA-MM-DD'. Padrão: hoje em America/Sao_Paulo (Req. 6.3). */
  firstVisitDate?: string;
  origin?: string | null;
  notes?: string | null;
  /** Padrão: agora. */
  stageEnteredAt?: Date;
  /** `false` para visitante de importação ainda não publicada. */
  visible?: boolean;
  importId?: string | null;
  tags?: readonly { id: string }[];
};

export async function createVisitor(sql: SqlClient, input: VisitorInput): Promise<VisitorRow> {
  const { workflow } = input;
  const stageId = input.stage?.id ?? workflow.stages[0]?.id;
  if (stageId === undefined) throw new Error('fábrica: workflow sem etapas; passe `stage` ou crie etapas');
  const responsibleId = input.responsible?.id ?? null;
  const createdBy = input.createdBy === undefined ? responsibleId : (input.createdBy?.id ?? null);
  const fullName = cleanName(input.fullName ?? `Visitante ${next()}`, LIMITS.visitorName);
  const phone = input.phone == null ? null : normalizePhone(input.phone);
  const firstVisitDate = input.firstVisitDate ?? todayInSaoPaulo(new Date());
  const stageEnteredAt = input.stageEnteredAt ?? new Date();
  const visible = input.visible ?? true;
  const importId = input.importId ?? null;
  const row = {
    email: input.email ?? null,
    address: input.address ?? null,
    origin: input.origin ?? null,
    notes: input.notes ?? null,
  };
  const { rows } = await sql.query<{ id: string }>(
    `INSERT INTO visitors (organization_id, workflow_id, stage_id, responsible_id, created_by, full_name, phone,
       email, address, first_visit_date, origin, notes, stage_entered_at, visible, import_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $12, $13, $14, $15) RETURNING id`,
    [
      workflow.organizationId,
      workflow.id,
      stageId,
      responsibleId,
      createdBy,
      fullName,
      phone,
      row.email,
      row.address,
      firstVisitDate,
      row.origin,
      row.notes,
      stageEnteredAt,
      visible,
      importId,
    ],
  );
  const id = one(rows, 'visitante').id;
  const tagIds = (input.tags ?? []).map((t) => t.id);
  if (tagIds.length > 0) {
    await sql.query(
      'INSERT INTO visitor_tags (visitor_id, tag_id, organization_id) SELECT $1::uuid, t, $2::uuid FROM unnest($3::uuid[]) AS t',
      [id, workflow.organizationId, tagIds],
    );
  }
  return {
    id,
    organizationId: workflow.organizationId,
    workflowId: workflow.id,
    stageId,
    responsibleId,
    createdBy,
    fullName,
    phone,
    ...row,
    firstVisitDate,
    stageEnteredAt,
    visible,
    importId,
    tagIds,
  };
}

export type NoteInput = {
  visitor: { id: string; organizationId: string };
  /** Padrão: sem autor (removido), com o nome em `authorName`. */
  author?: { id: string; name: string } | null;
  authorName?: string;
  body?: string;
  isContact?: boolean;
  channel?: 'whatsapp' | 'ligacao' | 'presencial' | 'outro' | null;
  createdAt?: Date;
};

/** Anotação do visitante. Devolve o id. */
export async function createNote(sql: SqlClient, input: NoteInput): Promise<string> {
  const isContact = input.isContact ?? false;
  const { rows } = await sql.query<{ id: string }>(
    `INSERT INTO notes (organization_id, visitor_id, author_id, author_name, body, is_contact, channel, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [
      input.visitor.organizationId,
      input.visitor.id,
      input.author?.id ?? null,
      input.author?.name ?? input.authorName ?? 'Autor removido',
      input.body ?? `Anotação ${next()}`,
      isContact,
      isContact ? (input.channel ?? 'whatsapp') : null,
      input.createdAt ?? new Date(),
    ],
  );
  return one(rows, 'nota').id;
}

export type EventInput = {
  visitor: { id: string; organizationId: string };
  /** Padrão: `edited`. */
  type?: 'created' | 'moved' | 'edited' | 'responsible_changed' | 'note_edited';
  actor?: { id: string; name: string } | null;
  createdAt?: Date;
};

/** Evento de histórico do visitante, só com tipo, ator e data. Devolve o id. */
export async function createEvent(sql: SqlClient, input: EventInput): Promise<string> {
  const { rows } = await sql.query<{ id: string }>(
    `INSERT INTO visitor_events (organization_id, visitor_id, type, actor_id, actor_name, created_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      input.visitor.organizationId,
      input.visitor.id,
      input.type ?? 'edited',
      input.actor?.id ?? null,
      input.actor?.name ?? null,
      input.createdAt ?? new Date(),
    ],
  );
  return one(rows, 'evento').id;
}

// ---------------------------------------------------------------------------
// Sessões
// ---------------------------------------------------------------------------

export type SessionInput = {
  /** Padrão: agora. Para sessão expirada, mais de 7 dias atrás. */
  lastSeenAt?: Date;
  createdAt?: Date;
  revokedAt?: Date | null;
  /** Padrão: o pepper de `TEST_SECRETS`, o mesmo que test/call.ts entrega a `setSecrets`. */
  pepper?: string;
};

/**
 * Grava uma sessão do usuário e devolve o token cru para o cookie `__Host-vs`. O hash é o de
 * auth/session.ts, o mesmo que `authenticate` calcula.
 */
export async function createSession(
  sql: SqlClient,
  user: { id: string },
  input: SessionInput = {},
): Promise<TestSession> {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token, input.pepper ?? TEST_SECRETS.sessionPepper);
  const lastSeenAt = input.lastSeenAt ?? new Date();
  const createdAt = input.createdAt ?? lastSeenAt;
  const revokedAt = input.revokedAt ?? null;
  const { rows } = await sql.query<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, created_at, last_seen_at, revoked_at)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [user.id, tokenHash, createdAt, lastSeenAt, revokedAt],
  );
  return {
    id: one(rows, 'sessão').id,
    userId: user.id,
    tokenHash,
    createdAt,
    lastSeenAt,
    revokedAt,
    token,
    cookie: `${SESSION_COOKIE}=${token}`,
  };
}

// ---------------------------------------------------------------------------
// Organização completa
// ---------------------------------------------------------------------------

export type SeededOrg = {
  org: OrgRow;
  gestor: UserRow;
  acolhedor: UserRow;
  workflow: WorkflowRow;
  tag: TagRow;
  /** Um visitante do Acolhedor, criado por ele, na primeira etapa e com a tag. */
  visitor: VisitorRow;
};

/**
 * Organização pronta para testes de rota: um Gestor e um Acolhedor ativos, um workflow com as etapas
 * do modelo inicial, uma tag e um visitante do Acolhedor. Chame duas vezes para testar isolamento.
 */
export async function seedOrg(sql: SqlClient, input: { name?: string } = {}): Promise<SeededOrg> {
  const org = await createOrg(sql, input);
  const gestor = await createUser(sql, { org, role: 'gestor' });
  const acolhedor = await createUser(sql, { org, role: 'acolhedor' });
  const workflow = await createWorkflow(sql, { org, createdBy: gestor });
  const tag = await createTag(sql, { org });
  const visitor = await createVisitor(sql, { workflow, responsible: acolhedor, tags: [tag], phone: '(11) 98765-4321' });
  return { org, gestor, acolhedor, workflow, tag, visitor };
}
