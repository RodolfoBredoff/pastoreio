// Sessões (design, "Autenticação" e passo 3 do pipeline; Req. 3.1, 3.9, 3.10, 16.1).
//
// Cookie `__Host-vs` com um token aleatório de 32 bytes em base64url. O banco guarda só
// SHA-256(token + pepper) em hexadecimal (`sessions.token_hash`, char(64)); o pepper vem do SSM.
// O SQL fica em repos/sessions.ts; aqui ficam o token, o cookie e as regras.
//
// - `startSession`: login (e aceite de convite, tarefa 8.4) grava a sessão e devolve o cookie.
// - `authenticate`: cada requisição autenticada. A sessão vale se `sessionIsValid` (shared/auth/tokens.ts)
//   aceitar e o usuário estiver `active`: usuário convidado ou desativado recebe 401 mesmo com sessão
//   aberta. `last_seen_at` é atualizado no máximo a cada 10 min, e junto vai um cookie novo com
//   Max-Age de 7 dias.
// - `clearSessionCookie`: o `Set-Cookie` do logout, com os mesmos atributos e Max-Age=0.
import { createHash, randomBytes } from 'node:crypto';
import { sessionIsValid, SESSION_IDLE_TIMEOUT_MS } from '@visitantes/shared/auth/tokens';
import type { Actor, Role } from '@visitantes/shared/policy';
import type { Db, SqlClient } from '../db/client.ts';
import { isConnectionError } from '../db/retry.ts';
import { cookieValue } from '../http.ts';
import { findSessionByTokenHash, insertSession, touchSession } from '../repos/sessions.ts';

export const SESSION_COOKIE = '__Host-vs';
export const SESSION_TOKEN_BYTES = 32;
/** 32 bytes em base64url, sem `=`: 43 caracteres. */
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** Max-Age do cookie: o mesmo prazo de inatividade da sessão (7 dias). */
export const SESSION_MAX_AGE_SECONDS = SESSION_IDLE_TIMEOUT_MS / 1000;
/** `last_seen_at` só é regravado se tiver mais de 10 min. */
export const LAST_SEEN_REFRESH_MS = 10 * 60_000;

/** Atributos do cookie de sessão (design): só HTTPS, fora do alcance do JavaScript e sem envio entre sites. */
const COOKIE_ATTRIBUTES = 'HttpOnly; Secure; SameSite=Strict';

export type AuthSession = {
  sessionId: string;
  actor: Actor;
  /** Nome do usuário, para os campos `author_name` e `actor_name`. */
  userName: string;
};

export type Authentication = {
  session: AuthSession;
  /** Cookie renovado, quando `last_seen_at` foi atualizado nesta requisição. */
  setCookie?: string;
};

export type AuthenticateInput = {
  /** Cookies da requisição (`requestCookies` de http.ts). */
  cookies: readonly string[];
  pepper: string;
  /** Chamado só quando há um token bem formado para procurar (na Lambda, `getDb`). */
  db: () => Db;
  /** Epoch ms */
  now: number;
  /** Falha ao gravar `last_seen_at`. A requisição segue: a sessão já foi validada. */
  onRefreshError?: (error: unknown) => void;
};

/** Token novo para o cookie de sessão. */
export function generateSessionToken(): string {
  return randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
}

/** SHA-256(token + pepper) em hexadecimal minúsculo, como fica em `sessions.token_hash`. */
export function hashSessionToken(token: string, pepper: string): string {
  return createHash('sha256').update(token + pepper, 'utf8').digest('hex');
}

/** `Set-Cookie` da sessão: HttpOnly, Secure, SameSite=Strict, Path=/ e Max-Age de 7 dias. */
export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}; ${COOKIE_ATTRIBUTES}`;
}

/** `Set-Cookie` que apaga o cookie de sessão no navegador: valor vazio, mesmos atributos e Max-Age=0. */
export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; ${COOKIE_ATTRIBUTES}`;
}

/** `true` para os perfis do sistema. */
export function isRole(role: string): role is Role {
  return role === 'gestor' || role === 'acolhedor';
}

export type StartedSession = {
  sessionId: string;
  /** `Set-Cookie` com o token novo. O token só existe aqui e no navegador. */
  setCookie: string;
};

/**
 * Abre uma sessão para o usuário: token novo, hash com o pepper gravado em `sessions` (com
 * `last_seen_at = now`) e o cookie para a resposta. Roda dentro da transação de quem chama.
 */
export async function startSession(
  sql: SqlClient,
  input: { userId: string; pepper: string; now: number },
): Promise<StartedSession> {
  if (input.pepper.length === 0) throw new Error('sessão: pepper vazio');
  const token = generateSessionToken();
  const sessionId = await insertSession(sql, {
    userId: input.userId,
    tokenHash: hashSessionToken(token, input.pepper),
    now: input.now,
  });
  return { sessionId, setCookie: sessionCookie(token) };
}

/**
 * Sessão da requisição, ou `null` (o pipeline responde 401) se não há cookie, o token está
 * malformado, não existe, foi revogado, passou 7 dias sem uso ou o usuário não está ativo.
 * Cookie ausente ou malformado não chega ao banco.
 */
export async function authenticate(input: AuthenticateInput): Promise<Authentication | null> {
  const token = cookieValue(input.cookies, SESSION_COOKIE);
  if (token === undefined || !SESSION_TOKEN.test(token) || input.pepper.length === 0) return null;

  const conn = await input.db().connect();
  let broken = false;
  try {
    const stored = await findSessionByTokenHash(conn, hashSessionToken(token, input.pepper));
    if (stored === null) return null;
    const { lastSeenAt, revokedAt, user } = stored;
    if (lastSeenAt === null || !sessionIsValid({ lastSeenAt, revokedAt }, input.now)) return null;
    if (user.status !== 'active' || !isRole(user.role)) return null;

    const session: AuthSession = {
      sessionId: stored.id,
      actor: { userId: user.id, orgId: user.organizationId, role: user.role },
      userName: user.name,
    };
    if (input.now - lastSeenAt <= LAST_SEEN_REFRESH_MS) return { session };

    try {
      const touched = await touchSession(conn, { sessionId: stored.id, now: input.now, minIntervalMs: LAST_SEEN_REFRESH_MS });
      // false: outra requisição simultânea já atualizou; o cookie dela já foi renovado.
      return touched ? { session, setCookie: sessionCookie(token) } : { session };
    } catch (error) {
      // No DSQL, duas requisições da mesma sessão ao mesmo tempo podem conflitar aqui (40001).
      // A sessão já foi validada: a requisição segue e a próxima tenta de novo.
      broken = isConnectionError(error);
      input.onRefreshError?.(error);
      return { session };
    }
  } catch (error) {
    broken = isConnectionError(error);
    throw error;
  } finally {
    conn.release(broken);
  }
}
