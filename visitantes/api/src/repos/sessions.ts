// SQL da tabela `sessions` (design, "Autenticação" e "Data Models"; Req. 3.1, 3.9, 3.10).
//
// O banco guarda só o hash do token (`token_hash`, SHA-256(token + pepper) em hexadecimal, calculado
// por `hashSessionToken` de auth/session.ts). As regras ficam em auth/session.ts e no `shared`
// (`sessionIsValid`); aqui só há leitura e gravação. Os instantes entram e saem em epoch ms.
import { SESSION_IDLE_TIMEOUT_MS } from '@visitantes/shared/auth/tokens';
import type { SqlClient } from '../db/client.ts';
import { toEpochMs } from './convert.ts';

/** Sessão encontrada pelo hash do token, com o usuário dela. */
export type StoredSession = {
  id: string;
  /** Epoch ms. `null` se o valor gravado não for um instante válido (a sessão não vale). */
  lastSeenAt: number | null;
  /**
   * Epoch ms, ou `null` se não foi revogada. Um `revoked_at` preenchido que não converte em instante
   * vira 0: qualquer valor gravado revoga.
   */
  revokedAt: number | null;
  user: {
    id: string;
    organizationId: string;
    /** Como está no banco; quem usa confere se é um `Role`. */
    role: string;
    /** `invited`, `active` ou `deactivated`. */
    status: string;
    name: string;
  };
};

type SessionRow = {
  session_id: string;
  last_seen_at: unknown;
  revoked_at: unknown;
  user_id: string;
  organization_id: string;
  role: string;
  status: string;
  name: string;
};

const SELECT_BY_TOKEN_HASH = `SELECT s.id AS session_id, s.last_seen_at, s.revoked_at,
  u.id AS user_id, u.organization_id, u.role, u.status, u.name
  FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = $1`;

/** Sessão com esse `token_hash`, ou `null`. Não confere validade nem situação do usuário. */
export async function findSessionByTokenHash(sql: SqlClient, tokenHash: string): Promise<StoredSession | null> {
  const { rows } = await sql.query<SessionRow>(SELECT_BY_TOKEN_HASH, [tokenHash]);
  const row = rows[0];
  if (row === undefined) return null;
  return {
    id: row.session_id,
    lastSeenAt: toEpochMs(row.last_seen_at),
    revokedAt: row.revoked_at == null ? null : (toEpochMs(row.revoked_at) ?? 0),
    user: {
      id: row.user_id,
      organizationId: row.organization_id,
      role: row.role,
      status: row.status,
      name: row.name,
    },
  };
}

const INSERT_SESSION = `INSERT INTO sessions (user_id, token_hash, created_at, last_seen_at)
  VALUES ($1, $2, $3, $3) RETURNING id`;

/** Grava uma sessão nova, com `created_at` e `last_seen_at` em `now`. Devolve o id. */
export async function insertSession(sql: SqlClient, input: { userId: string; tokenHash: string; now: number }): Promise<string> {
  const { rows } = await sql.query<{ id: string }>(INSERT_SESSION, [input.userId, input.tokenHash, new Date(input.now)]);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('sessions: INSERT não devolveu o id');
  return id;
}

// Começa com UPDATE: o session.test.ts reconhece a atualização por esse prefixo para simular falha.
const TOUCH_SESSION = `UPDATE sessions SET last_seen_at = $2
  WHERE id = $1 AND revoked_at IS NULL AND last_seen_at < $3`;

/**
 * Grava `last_seen_at = now` se a sessão não foi revogada e o valor atual é anterior a
 * `now - minIntervalMs`. `false` só quando o banco diz que nada mudou (outra requisição já atualizou,
 * ou a sessão foi revogada no meio); sem contagem de linhas, conta como atualizado.
 */
export async function touchSession(
  sql: SqlClient,
  input: { sessionId: string; now: number; minIntervalMs: number },
): Promise<boolean> {
  const result = await sql.query(TOUCH_SESSION, [
    input.sessionId,
    new Date(input.now),
    new Date(input.now - input.minIntervalMs),
  ]);
  return result.rowCount !== 0;
}

const REVOKE_SESSION = 'UPDATE sessions SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL';

/** Revoga a sessão (`revoked_at = now`). `false` se ela não existe ou já estava revogada. */
export async function revokeSession(sql: SqlClient, input: { sessionId: string; now: number }): Promise<boolean> {
  const result = await sql.query(REVOKE_SESSION, [input.sessionId, new Date(input.now)]);
  return (result.rowCount ?? 0) > 0;
}

// Só as sessões que ainda podem valer: as que passaram de 7 dias sem uso já são recusadas por
// `sessionIsValid`, e deixá-las de fora mantém o UPDATE pequeno (o DSQL aceita até 3.000 linhas por
// transação, e as sessões vencidas nunca são apagadas).
const REVOKE_USER_SESSIONS = `UPDATE sessions SET revoked_at = $2
  WHERE user_id = $1 AND revoked_at IS NULL AND last_seen_at >= $3`;

/**
 * Revoga todas as sessões do usuário que ainda valeriam (`revoked_at = now`): redefinição de senha
 * (Req. 3.6) e desativação (Req. 4.4, tarefa 9.1). Devolve quantas foram revogadas.
 */
export async function revokeUserSessions(sql: SqlClient, input: { userId: string; now: number }): Promise<number> {
  const result = await sql.query(REVOKE_USER_SESSIONS, [
    input.userId,
    new Date(input.now),
    new Date(input.now - SESSION_IDLE_TIMEOUT_MS),
  ]);
  return result.rowCount ?? 0;
}
