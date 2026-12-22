// SQL da tabela `auth_tokens`: convites e links de redefinição de senha (design, "Autenticação" e
// "Data Models"; Req. 3.4, 3.5, 3.6, 4.8).
//
// O banco guarda só o hash do token (`token_hash`, SHA-256 em hexadecimal, calculado por
// `hashAuthToken` de auth/auth-tokens.ts), o tipo, `expires_at` e `used_at`. As regras (prazo, uso
// único, situação do usuário) ficam em auth/auth-tokens.ts; aqui só há leitura e gravação. Os
// instantes entram e saem em epoch ms.
import type { TokenKind } from '@visitantes/shared/auth/tokens';
import type { SqlClient } from '../db/client.ts';
import { toEpochMs } from './convert.ts';

/** Token encontrado pelo hash, com o usuário dono e a organização dele. */
export type StoredAuthToken = {
  id: string;
  /** Como está no banco (`invite` ou `reset`, pelo CHECK). */
  kind: string;
  /** Epoch ms. `null` se o valor gravado não for um instante válido (o token não vale). */
  createdAt: number | null;
  expiresAt: number | null;
  /**
   * Epoch ms, ou `null` se nunca foi usado. Um `used_at` preenchido que não converte em instante vira
   * 0: qualquer valor gravado conta como usado.
   */
  usedAt: number | null;
  user: {
    id: string;
    organizationId: string;
    organizationName: string;
    name: string;
    email: string;
    /** Como está no banco; quem usa confere se é um `Role`. */
    role: string;
    /** `invited`, `active` ou `deactivated`. */
    status: string;
  };
};

type TokenRow = {
  token_id: string;
  kind: string;
  created_at: unknown;
  expires_at: unknown;
  used_at: unknown;
  user_id: string;
  organization_id: string;
  organization_name: string;
  name: string;
  email: string;
  role: string;
  status: string;
};

const SELECT_BY_HASH = `SELECT t.id AS token_id, t.kind, t.created_at, t.expires_at, t.used_at,
  u.id AS user_id, u.organization_id, o.name AS organization_name, u.name, u.email, u.role, u.status
  FROM auth_tokens t
  JOIN users u ON u.id = t.user_id
  JOIN organizations o ON o.id = u.organization_id
  WHERE t.token_hash = $1`;

/** Token com esse `token_hash`, ou `null`. Não confere tipo, prazo, uso nem situação do usuário. */
export async function findAuthTokenByHash(sql: SqlClient, tokenHash: string): Promise<StoredAuthToken | null> {
  const { rows } = await sql.query<TokenRow>(SELECT_BY_HASH, [tokenHash]);
  const row = rows[0];
  if (row === undefined) return null;
  return {
    id: row.token_id,
    kind: row.kind,
    createdAt: toEpochMs(row.created_at),
    expiresAt: toEpochMs(row.expires_at),
    usedAt: row.used_at == null ? null : (toEpochMs(row.used_at) ?? 0),
    user: {
      id: row.user_id,
      organizationId: row.organization_id,
      organizationName: row.organization_name,
      name: row.name,
      email: row.email,
      role: row.role,
      status: row.status,
    },
  };
}

const INSERT_TOKEN = `INSERT INTO auth_tokens (user_id, kind, token_hash, created_at, expires_at)
  VALUES ($1, $2, $3, $4, $5) RETURNING id`;

/** Grava um token novo, ainda não usado. Devolve o id. */
export async function insertAuthToken(
  sql: SqlClient,
  input: { userId: string; kind: TokenKind; tokenHash: string; now: number; expiresAt: number },
): Promise<string> {
  const { rows } = await sql.query<{ id: string }>(INSERT_TOKEN, [
    input.userId,
    input.kind,
    input.tokenHash,
    new Date(input.now),
    new Date(input.expiresAt),
  ]);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('auth_tokens: INSERT não devolveu o id');
  return id;
}

const DELETE_UNUSED = 'DELETE FROM auth_tokens WHERE user_id = $1 AND kind = $2 AND used_at IS NULL';

/**
 * Apaga os tokens ainda não usados do usuário com esse tipo (Req. 4.8: um convite novo invalida os
 * anteriores). Os já usados ficam. Devolve quantos foram apagados.
 */
export async function deleteUnusedAuthTokens(sql: SqlClient, input: { userId: string; kind: TokenKind }): Promise<number> {
  const result = await sql.query(DELETE_UNUSED, [input.userId, input.kind]);
  return result.rowCount ?? 0;
}

const MARK_USED = 'UPDATE auth_tokens SET used_at = $2 WHERE id = $1 AND used_at IS NULL';

/**
 * Marca o token como usado (`used_at = now`) só se ainda não foi usado. `false` quando nada mudou:
 * outra requisição usou o mesmo token antes. É o que garante o uso único sob concorrência: no
 * Postgres a segunda transação espera a primeira e não acha a linha; no DSQL a segunda falha no
 * COMMIT com 40001, e na nova tentativa do `withTx` o token já aparece como usado.
 */
export async function markAuthTokenUsed(sql: SqlClient, input: { tokenId: string; now: number }): Promise<boolean> {
  const result = await sql.query(MARK_USED, [input.tokenId, new Date(input.now)]);
  return (result.rowCount ?? 0) > 0;
}
