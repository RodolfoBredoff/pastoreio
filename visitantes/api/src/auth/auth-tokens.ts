// Tokens de convite e de redefinição de senha (design, "Autenticação" → "Convite e redefinição";
// Req. 3.4, 3.5, 3.6, 4.8). O SQL fica em repos/auth-tokens.ts.
//
// - Token: 32 bytes aleatórios em base64url (43 caracteres). Só existe no link do e-mail.
// - Hash: SHA-256 do token em hexadecimal (`auth_tokens.token_hash`, char(64)), sem o pepper das
//   sessões. Com 256 bits aleatórios, o hash sozinho já não permite achar o token; o pepper não
//   acrescentaria proteção e obrigaria o CLI `create-org` (tarefa 8.7), que roda fora da Lambda, a
//   ler o segredo do SSM só para emitir um convite.
// - Link: `<ALLOWED_ORIGIN>/convite#t=<token>` e `<ALLOWED_ORIGIN>/redefinir-senha#t=<token>`. O
//   fragmento não é enviado ao servidor pelo navegador, então o token não aparece nos logs do
//   CloudFront; o portal lê o fragmento e manda o token no corpo do POST.
// - Prazo: `expires_at = now + TOKEN_TTL_MS[kind]` (7 dias para convite, 1 hora para redefinição).
//   A validade é conferida por `tokenIsValid` do `shared` (uso único e idade desde `created_at`, com
//   o prazo inclusivo) e também por `now <= expires_at`.
// - Invalidação: emitir um token apaga os tokens ainda não usados do mesmo usuário e do mesmo tipo
//   (Req. 4.8). Um link antigo passa a ser desconhecido e recebe o mesmo 410 de um link usado.
// - Uso único: `consumeAuthToken` marca `used_at` com UPDATE condicional (`used_at IS NULL`) dentro
//   da transação de quem chama. Se outra requisição usou o token antes, nada muda e o token não vale.
//
// Tudo aqui roda dentro de `withTx`, que pode repetir a função até 3 vezes: cada tentativa gera um
// token novo, e vale o da tentativa que fez COMMIT (o que `withTx` devolve). E-mail só depois do COMMIT.
import { createHash, randomBytes } from 'node:crypto';
import { tokenIsValid, TOKEN_TTL_MS, type TokenKind } from '@visitantes/shared/auth/tokens';
import type { UserStatus } from '@visitantes/shared/users';
import type { SqlClient } from '../db/client.ts';
import {
  deleteUnusedAuthTokens,
  findAuthTokenByHash,
  insertAuthToken,
  markAuthTokenUsed,
  type StoredAuthToken,
} from '../repos/auth-tokens.ts';
import { allowedOriginFromEnv } from './origin-guard.ts';

export const AUTH_TOKEN_BYTES = 32;

/** Caminho do portal que abre cada tipo de link (rotas públicas do portal, design "Portal_Visitantes"). */
export const AUTH_LINK_PATHS: Readonly<Record<TokenKind, string>> = {
  invite: '/convite',
  reset: '/redefinir-senha',
};

/**
 * Situação que o usuário precisa ter para o token valer: o convite só ativa conta `invited`, e a
 * redefinição só troca a senha de conta `active`. Um convidado que foi desativado não ativa a conta
 * pelo convite, e um desativado não troca a senha.
 */
export const REQUIRED_USER_STATUS: Readonly<Record<TokenKind, UserStatus>> = {
  invite: 'invited',
  reset: 'active',
};

/** Token novo para o link. */
export function generateAuthToken(): string {
  return randomBytes(AUTH_TOKEN_BYTES).toString('base64url');
}

/** SHA-256(token) em hexadecimal minúsculo, como fica em `auth_tokens.token_hash`. */
export function hashAuthToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Link do e-mail: `<origem do portal><caminho do tipo>#t=<token>`. */
export function authLink(kind: TokenKind, token: string, origin: string = allowedOriginFromEnv()): string {
  return `${origin}${AUTH_LINK_PATHS[kind]}#t=${token}`;
}

export type IssuedToken = {
  /** Token cru, para o link. Não grave nem registre em log. */
  token: string;
  /** Epoch ms */
  expiresAt: number;
};

/**
 * Emite um token do tipo para o usuário: apaga os não usados do mesmo tipo e grava o novo, com
 * `expires_at = now + TOKEN_TTL_MS[kind]`. Roda dentro da transação de quem chama. Não confere a
 * situação do usuário: isso é de quem chama (a redefinição só é pedida para conta `active`, o convite
 * só é enviado para conta `invited`).
 */
export async function issueAuthToken(
  sql: SqlClient,
  input: { userId: string; kind: TokenKind; now: number },
): Promise<IssuedToken> {
  const token = generateAuthToken();
  const expiresAt = input.now + TOKEN_TTL_MS[input.kind];
  await deleteUnusedAuthTokens(sql, { userId: input.userId, kind: input.kind });
  await insertAuthToken(sql, { userId: input.userId, kind: input.kind, tokenHash: hashAuthToken(token), now: input.now, expiresAt });
  return { token, expiresAt };
}

/** Dono do token consumido. */
export type TokenOwner = StoredAuthToken['user'];

/** `true` se o token gravado vale agora para `kind`: tipo certo, não usado, dentro do prazo e usuário na situação exigida. */
export function storedTokenIsValid(stored: StoredAuthToken, kind: TokenKind, now: number): boolean {
  if (stored.kind !== kind) return false;
  if (stored.createdAt === null || stored.expiresAt === null) return false;
  if (!tokenIsValid({ createdAt: stored.createdAt, usedAt: stored.usedAt, kind }, now)) return false;
  if (now > stored.expiresAt) return false;
  return stored.user.status === REQUIRED_USER_STATUS[kind];
}

/**
 * Usa o token: se ele vale para `kind` (`storedTokenIsValid`), marca `used_at = now` e devolve o
 * dono. `null` se o token não existe, é de outro tipo, já foi usado, venceu, o usuário não está na
 * situação exigida ou outra requisição usou o token no meio tempo. Roda dentro da transação de quem
 * chama: se a transação desfizer, o token volta a valer.
 */
export async function consumeAuthToken(
  sql: SqlClient,
  input: { token: string; kind: TokenKind; now: number },
): Promise<TokenOwner | null> {
  const stored = await findAuthTokenByHash(sql, hashAuthToken(input.token));
  if (stored === null || !storedTokenIsValid(stored, input.kind, input.now)) return null;
  const marked = await markAuthTokenUsed(sql, { tokenId: stored.id, now: input.now });
  return marked ? stored.user : null;
}
