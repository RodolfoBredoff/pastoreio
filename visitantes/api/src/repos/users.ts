// SQL da tabela `users`:
// - autenticação: login por `email_key`, perfil do `GET /api/me`, troca do hash da senha, aceite do
//   convite e redefinição de senha;
// - gestão de usuários (`/api/users`, tarefa 9.1): lista, criação, edição, Gestores ativos lidos com
//   `FOR UPDATE` e a remoção em lotes (fim do arquivo).
//
// Toda consulta por id também filtra `organization_id` (Req. 2.3); o login é a exceção, porque ainda
// não há ator e o `email_key` é único no sistema inteiro.
import type { Role } from '@visitantes/shared/policy';
import type { UserStatus, UserSummary } from '@visitantes/shared/users';
import type { SqlClient } from '../db/client.ts';
import { toEpochMs } from './convert.ts';

/** Usuário com a organização, como o `GET /api/me` mostra. */
export type UserProfile = {
  id: string;
  organizationId: string;
  organizationName: string;
  name: string;
  email: string;
  /** Como está no banco (`gestor` ou `acolhedor`, pelo CHECK); quem usa confere se é um `Role`. */
  role: string;
  /** `invited`, `active` ou `deactivated`. */
  status: string;
};

/** Usuário do login: o perfil mais o hash da senha (`null` enquanto o convite não foi aceito). */
export type LoginUser = UserProfile & { passwordHash: string | null };

type ProfileRow = {
  id: string;
  organization_id: string;
  organization_name: string;
  name: string;
  email: string;
  role: string;
  status: string;
};

const PROFILE_COLUMNS = `u.id, u.organization_id, o.name AS organization_name, u.name, u.email, u.role, u.status`;

const SELECT_FOR_LOGIN = `SELECT ${PROFILE_COLUMNS}, u.password_hash
  FROM users u JOIN organizations o ON o.id = u.organization_id
  WHERE u.email_key = $1`;

const SELECT_PROFILE = `SELECT ${PROFILE_COLUMNS}
  FROM users u JOIN organizations o ON o.id = u.organization_id
  WHERE u.id = $1 AND u.organization_id = $2`;

const UPDATE_PASSWORD_HASH = `UPDATE users SET password_hash = $3, updated_at = $4
  WHERE id = $1 AND password_hash = $2`;

function toProfile(row: ProfileRow): UserProfile {
  return {
    id: row.id,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
  };
}

/** Usuário com esse `email_key` (de `emailKey` do `shared`), em qualquer situação, ou `null`. */
export async function findUserForLogin(sql: SqlClient, emailKey: string): Promise<LoginUser | null> {
  const { rows } = await sql.query<ProfileRow & { password_hash: string | null }>(SELECT_FOR_LOGIN, [emailKey]);
  const row = rows[0];
  if (row === undefined) return null;
  return { ...toProfile(row), passwordHash: row.password_hash };
}

/** Perfil do usuário na organização, em qualquer situação, ou `null`. */
export async function findUserProfile(
  sql: SqlClient,
  input: { userId: string; organizationId: string },
): Promise<UserProfile | null> {
  const { rows } = await sql.query<ProfileRow>(SELECT_PROFILE, [input.userId, input.organizationId]);
  const row = rows[0];
  return row === undefined ? null : toProfile(row);
}

const ACTIVATE_INVITED = `UPDATE users SET password_hash = $2, status = 'active', updated_at = $3
  WHERE id = $1 AND status = 'invited'`;

/**
 * Aceite do convite (Req. 3.4): grava a senha e passa o usuário de `invited` para `active`. `false`
 * se o usuário não existe ou não está mais `invited` (desativado ou já ativo).
 */
export async function activateInvitedUser(
  sql: SqlClient,
  input: { userId: string; passwordHash: string; now: number },
): Promise<boolean> {
  const result = await sql.query(ACTIVATE_INVITED, [input.userId, input.passwordHash, new Date(input.now)]);
  return (result.rowCount ?? 0) > 0;
}

const SET_ACTIVE_PASSWORD = `UPDATE users SET password_hash = $2, updated_at = $3
  WHERE id = $1 AND status = 'active'`;

/** Redefinição de senha (Req. 3.6): grava o hash novo. `false` se o usuário não existe ou não está `active`. */
export async function setActiveUserPassword(
  sql: SqlClient,
  input: { userId: string; passwordHash: string; now: number },
): Promise<boolean> {
  const result = await sql.query(SET_ACTIVE_PASSWORD, [input.userId, input.passwordHash, new Date(input.now)]);
  return (result.rowCount ?? 0) > 0;
}

/**
 * Troca o hash da senha só se ele ainda for `from`: uma redefinição feita no meio tempo não é
 * desfeita. `false` quando nada mudou.
 */
export async function replacePasswordHash(
  sql: SqlClient,
  input: { userId: string; from: string; to: string; now: number },
): Promise<boolean> {
  const result = await sql.query(UPDATE_PASSWORD_HASH, [input.userId, input.from, input.to, new Date(input.now)]);
  return (result.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Gestão de usuários (`/api/users`, tarefa 9.1; Req. 4.1–4.8, 6.8)
// ---------------------------------------------------------------------------

/** Usuário como a gestão de usuários mostra. Nunca leva o hash da senha nem tokens. */
export type ManagedUser = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  status: UserStatus;
  /** Epoch ms */
  createdAt: number | null;
  /** Último uso de uma sessão do usuário (`max(sessions.last_seen_at)`), em epoch ms; `null` se nunca entrou. */
  lastSeenAt: number | null;
};

/** O que as regras de alteração precisam: o resumo do `shared` mais os campos que o PATCH mantém. */
export type UserState = UserSummary & { name: string; phone: string | null; hasPassword: boolean };

/** Usuário que pode ser Responsável de um visitante (Req. 6.8). */
export type AssignableUser = { id: string; name: string };

/** Usuário de uma organização. */
export type UserScope = { orgId: string; userId: string };

/** Resultado de um lote: quantas linhas mudaram e se pode haver mais. */
export type BatchResult = { count: number; more: boolean };

function toRole(value: string): Role {
  if (value === 'gestor' || value === 'acolhedor') return value;
  throw new Error('users: perfil desconhecido no banco');
}

function toStatus(value: string): UserStatus {
  if (value === 'invited' || value === 'active' || value === 'deactivated') return value;
  throw new Error('users: situação desconhecida no banco');
}

type ManagedRow = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  status: string;
  created_at: unknown;
  last_seen_at: unknown;
};

function toManaged(row: ManagedRow): ManagedUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    role: toRole(row.role),
    status: toStatus(row.status),
    createdAt: toEpochMs(row.created_at),
    lastSeenAt: row.last_seen_at == null ? null : toEpochMs(row.last_seen_at),
  };
}

// Uma junção agrupada em vez de uma subconsulta por usuário: `sessions` não tem índice por user_id,
// e assim a tabela é lida uma vez só. O GROUP BY lista todas as colunas para não depender de o banco
// reconhecer a dependência funcional da chave primária.
const SELECT_MANAGED = `SELECT u.id, u.name, u.email, u.phone, u.role, u.status, u.created_at,
    max(s.last_seen_at) AS last_seen_at
  FROM users u LEFT JOIN sessions s ON s.user_id = u.id
  WHERE u.organization_id = $1`;
const GROUP_MANAGED = 'GROUP BY u.id, u.name, u.email, u.phone, u.role, u.status, u.created_at';

/** Todos os usuários da organização, em qualquer situação, sem ordem definida. */
export async function listOrgUsers(sql: SqlClient, orgId: string): Promise<ManagedUser[]> {
  const { rows } = await sql.query<ManagedRow>(`${SELECT_MANAGED} ${GROUP_MANAGED}`, [orgId]);
  return rows.map(toManaged);
}

/** O usuário, se for da organização. */
export async function findManagedUser(sql: SqlClient, scope: UserScope): Promise<ManagedUser | null> {
  const { rows } = await sql.query<ManagedRow>(`${SELECT_MANAGED} AND u.id = $2 ${GROUP_MANAGED}`, [
    scope.orgId,
    scope.userId,
  ]);
  const row = rows[0];
  return row === undefined ? null : toManaged(row);
}

const SELECT_STATE = `SELECT id, name, phone, role, status, password_hash IS NOT NULL AS has_password
  FROM users WHERE id = $1 AND organization_id = $2`;

/** Perfil, situação e campos editáveis do usuário, se for da organização. */
export async function findUserState(sql: SqlClient, scope: UserScope): Promise<UserState | null> {
  const { rows } = await sql.query<{
    id: string;
    name: string;
    phone: string | null;
    role: string;
    status: string;
    has_password: boolean;
  }>(SELECT_STATE, [scope.userId, scope.orgId]);
  const row = rows[0];
  if (row === undefined) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    role: toRole(row.role),
    status: toStatus(row.status),
    hasPassword: row.has_password === true,
  };
}

/** `true` se algum usuário, de qualquer organização, já tem esse `email_key` (UNIQUE global, Req. 4.2). */
export async function emailKeyInUse(sql: SqlClient, emailKey: string): Promise<boolean> {
  const { rows } = await sql.query('SELECT 1 FROM users WHERE email_key = $1', [emailKey]);
  return rows.length > 0;
}

const INSERT_INVITED = `INSERT INTO users (organization_id, name, email, email_key, phone, role, status, created_at, updated_at)
  VALUES ($1, $2, $3, $4, $5, $6, 'invited', $7, $7)
  RETURNING id, name, email, phone, role, status, created_at`;

/**
 * Grava o usuário `invited`, sem senha (Req. 4.1). Viola a UNIQUE de `email_key` (23505) se o e-mail
 * já existir; quem chama confere antes com `emailKeyInUse` e traduz o 23505 de uma corrida.
 */
export async function insertInvitedUser(
  sql: SqlClient,
  input: { orgId: string; name: string; email: string; emailKey: string; phone: string | null; role: Role; now: number },
): Promise<ManagedUser> {
  const { rows } = await sql.query<Omit<ManagedRow, 'last_seen_at'>>(INSERT_INVITED, [
    input.orgId,
    input.name,
    input.email,
    input.emailKey,
    input.phone,
    input.role,
    new Date(input.now),
  ]);
  const row = rows[0];
  if (row === undefined) throw new Error('users: INSERT não devolveu a linha');
  return toManaged({ ...row, last_seen_at: null });
}

const UPDATE_USER = `UPDATE users SET name = $3, phone = $4, role = $5, status = $6, updated_at = $7
  WHERE id = $1 AND organization_id = $2`;

/** Grava nome, telefone, perfil e situação. `false` se o usuário não é da organização. */
export async function updateUser(
  sql: SqlClient,
  input: UserScope & { name: string; phone: string | null; role: Role; status: UserStatus; now: number },
): Promise<boolean> {
  const result = await sql.query(UPDATE_USER, [
    input.userId,
    input.orgId,
    input.name,
    input.phone,
    input.role,
    input.status,
    new Date(input.now),
  ]);
  return (result.rowCount ?? 0) > 0;
}

// FOR UPDATE: no DSQL as linhas lidas entram na checagem de conflito como se a transação tivesse
// gravado nelas. Duas transações que leem o mesmo conjunto assim conflitam no COMMIT (40001), e a
// segunda repete pelo `withTx` já vendo o que a primeira gravou. No Postgres (e no PGlite) são travas
// de linha comuns. Sem agregação: o Postgres não aceita FOR UPDATE com count().
const LOCK_ACTIVE_GESTORS = `SELECT id, role, status FROM users
  WHERE organization_id = $1 AND role = 'gestor' AND status = 'active'
  FOR UPDATE`;

/**
 * Gestores ativos da organização, lidos com `SELECT ... FOR UPDATE` para a regra "sempre há um Gestor
 * ativo" (Req. 4.6). Ver o cabeçalho de routes/users.ts.
 */
export async function lockActiveGestors(sql: SqlClient, orgId: string): Promise<UserSummary[]> {
  const { rows } = await sql.query<{ id: string; role: string; status: string }>(LOCK_ACTIVE_GESTORS, [orgId]);
  return rows.map((r) => ({ id: r.id, role: toRole(r.role), status: toStatus(r.status) }));
}

/** Usuários ativos da organização, que podem ser Responsável (Req. 6.8), sem ordem definida. */
export async function listAssignableUsers(sql: SqlClient, orgId: string): Promise<AssignableUser[]> {
  const { rows } = await sql.query<AssignableUser>(
    "SELECT id, name FROM users WHERE organization_id = $1 AND status = 'active'",
    [orgId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name }));
}

/** Nome da organização (o e-mail de convite mostra). */
export async function findOrganizationName(sql: SqlClient, orgId: string): Promise<string> {
  const { rows } = await sql.query<{ name: string }>('SELECT name FROM organizations WHERE id = $1', [orgId]);
  const name = rows[0]?.name;
  if (name === undefined) throw new Error('users: organização não encontrada');
  return name;
}

// --- Remoção em lotes (Req. 4.5) ------------------------------------------------------------------
//
// O DSQL aceita até 3.000 linhas e 10 MiB alterados por transação (design, "Limites por transação").
// Cada lote fica em até 2.900 linhas. No lote dos visitantes o UPDATE regrava a linha inteira, e um
// visitante com todos os textos no tamanho máximo tem uns 3 mil caracteres: 2.900 deles passam de
// 10 MiB. Por isso esse lote também para em cerca de 8 MiB de texto, contado com `octet_length`.

/** Linhas por transação nos lotes da remoção. */
export const REMOVAL_BATCH_ROWS = 2900;
/** Bytes de texto por transação no lote dos visitantes. */
export const REMOVAL_BATCH_TEXT_BYTES = 8 * 1024 * 1024;

/**
 * Começo de `rows` cuja soma de `bytes` cabe em `maxBytes`. Leva sempre a primeira linha, mesmo maior
 * que o limite, para que um lote nunca fique vazio enquanto houver linhas.
 */
export function takeWithinBytes<T extends { bytes: number }>(rows: readonly T[], maxBytes: number): T[] {
  const out: T[] = [];
  let total = 0;
  for (const row of rows) {
    if (out.length > 0 && total + row.bytes > maxBytes) break;
    out.push(row);
    total += row.bytes;
  }
  return out;
}

const SELECT_RESPONSIBLE_BATCH = `SELECT id,
    octet_length(full_name) + coalesce(octet_length(phone), 0) + coalesce(octet_length(email), 0)
      + coalesce(octet_length(address), 0) + coalesce(octet_length(origin), 0) + coalesce(octet_length(notes), 0)
      AS text_bytes
  FROM visitors WHERE organization_id = $1 AND responsible_id = $2
  LIMIT ${REMOVAL_BATCH_ROWS}`;

const CLEAR_RESPONSIBLE = `UPDATE visitors SET responsible_id = NULL, updated_at = $3
  WHERE organization_id = $1 AND responsible_id = $2 AND id = ANY($4::uuid[])`;

/**
 * Um lote: tira o usuário de Responsável de até 2.900 visitantes da organização (e cerca de 8 MiB de
 * texto), inclusive os de importação ainda não publicada (`visible = false`). `more` diz se pode
 * haver mais visitantes para outro lote.
 */
export async function clearResponsibleBatch(sql: SqlClient, input: UserScope & { now: number }): Promise<BatchResult> {
  const { rows } = await sql.query<{ id: string; text_bytes: number | string }>(SELECT_RESPONSIBLE_BATCH, [
    input.orgId,
    input.userId,
  ]);
  if (rows.length === 0) return { count: 0, more: false };
  const batch = takeWithinBytes(
    rows.map((r) => ({ id: r.id, bytes: Number(r.text_bytes) })),
    REMOVAL_BATCH_TEXT_BYTES,
  );
  const result = await sql.query(CLEAR_RESPONSIBLE, [
    input.orgId,
    input.userId,
    new Date(input.now),
    batch.map((v) => v.id),
  ]);
  return { count: result.rowCount ?? 0, more: rows.length === REMOVAL_BATCH_ROWS || batch.length < rows.length };
}

async function deleteBatch(sql: SqlClient, table: 'sessions' | 'auth_tokens', userId: string): Promise<BatchResult> {
  const result = await sql.query(
    `DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE user_id = $1 LIMIT ${REMOVAL_BATCH_ROWS})`,
    [userId],
  );
  const count = result.rowCount ?? 0;
  return { count, more: count === REMOVAL_BATCH_ROWS };
}

/** Um lote: apaga até 2.900 sessões do usuário (as revogadas e as vencidas também). */
export function deleteSessionsBatch(sql: SqlClient, userId: string): Promise<BatchResult> {
  return deleteBatch(sql, 'sessions', userId);
}

/** Um lote: apaga até 2.900 convites e links de redefinição do usuário, usados ou não. */
export function deleteAuthTokensBatch(sql: SqlClient, userId: string): Promise<BatchResult> {
  return deleteBatch(sql, 'auth_tokens', userId);
}

const REMOVAL_LEFTOVERS = `SELECT
    EXISTS (SELECT 1 FROM visitors WHERE organization_id = $1 AND responsible_id = $2)
    OR EXISTS (SELECT 1 FROM sessions WHERE user_id = $2)
    OR EXISTS (SELECT 1 FROM auth_tokens WHERE user_id = $2) AS pending`;

/** `true` se ainda há visitante com o usuário de Responsável, sessão ou token dele. */
export async function hasRemovalLeftovers(sql: SqlClient, scope: UserScope): Promise<boolean> {
  const { rows } = await sql.query<{ pending: boolean }>(REMOVAL_LEFTOVERS, [scope.orgId, scope.userId]);
  return rows[0]?.pending === true;
}

/**
 * Apaga a linha do usuário. Antes, os lotes acima precisam ter esvaziado sessões e tokens (chaves
 * estrangeiras). `notes.author_id`, `visitor_events.actor_id` e os `created_by` ficam como estão:
 * os nomes estão guardados em `author_name` e `actor_name` (design, "Snapshots de nome").
 */
export async function deleteUserRow(sql: SqlClient, scope: UserScope): Promise<boolean> {
  const result = await sql.query('DELETE FROM users WHERE id = $1 AND organization_id = $2', [
    scope.userId,
    scope.orgId,
  ]);
  return (result.rowCount ?? 0) > 0;
}
