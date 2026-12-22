// SQL da criação de uma Organização com o primeiro Gestor, usado pelo CLI `create-org` (Req. 2.1).
//
// Só o papel `admin` do DSQL grava em `organizations`: o `app_user` da Lambda tem apenas SELECT
// nessa tabela (migration 025). Por isso estas funções rodam na conexão admin do CLI, e não na API.
// A criação de usuários pelo Gestor (`POST /api/users`, tarefa 9.1) fica em repos/users.ts.
import { nameKey } from '@visitantes/shared/names';
import type { Role } from '@visitantes/shared/policy';
import type { SqlClient } from '../db/client.ts';

function returnedId(rows: { id: string }[], table: string): string {
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`${table}: INSERT não devolveu o id`);
  return id;
}

/** Grava a Organização com `created_at = now`. Devolve o id. */
export async function insertOrganization(sql: SqlClient, input: { name: string; now: number }): Promise<string> {
  const { rows } = await sql.query<{ id: string }>(
    'INSERT INTO organizations (name, created_at) VALUES ($1, $2) RETURNING id',
    [input.name, new Date(input.now)],
  );
  return returnedId(rows, 'organizations');
}

/**
 * Organizações cujo nome tem a mesma `nameKey` de `name` (sem diferença de maiúsculas e espaços).
 * O DDL não impede nomes repetidos; o CLI só avisa. A comparação é feita aqui, com a `nameKey` do
 * `shared`, porque o SQL não reproduz o mesmo case folding. A tabela tem uma linha por igreja.
 */
export async function findOrganizationsNamed(sql: SqlClient, name: string): Promise<{ id: string; name: string }[]> {
  const { rows } = await sql.query<{ id: string; name: string }>('SELECT id, name FROM organizations ORDER BY created_at, id');
  const key = nameKey(name);
  return rows.filter((row) => nameKey(row.name) === key);
}

/**
 * Grava um usuário `invited`, sem senha (o convite define a senha no aceite). `emailKey` vem de
 * `emailKey` do `shared`; a coluna é UNIQUE no sistema inteiro (Req. 4.2). Devolve o id.
 */
export async function insertInvitedUser(
  sql: SqlClient,
  input: { organizationId: string; name: string; email: string; emailKey: string; role: Role; now: number },
): Promise<string> {
  const now = new Date(input.now);
  const { rows } = await sql.query<{ id: string }>(
    `INSERT INTO users (organization_id, name, email, email_key, role, status, password_hash, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'invited', NULL, $6, $6) RETURNING id`,
    [input.organizationId, input.name, input.email, input.emailKey, input.role, now],
  );
  return returnedId(rows, 'users');
}
