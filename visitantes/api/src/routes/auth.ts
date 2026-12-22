// `POST /api/auth/login`, `POST /api/auth/logout` e `GET /api/me` (design, "Autenticação" e
// "Endpoints"; Req. 3.1, 3.2, 3.3, 3.9, 3.10, 9.10).
//
// Login, dentro de uma transação (`withTx`):
//  1. Lê o estado de `login_throttle` do `emailKey`. Bloqueado: 429 sem conferir a senha e sem
//     registrar a tentativa (contrato de shared/auth/throttle.ts).
//  2. Procura o usuário e confere a senha. Todo caminho custa um scrypt: e-mail desconhecido usa
//     `verifyAgainstDummy`, e convidado sem senha cai no hash fictício dentro de `verifyPassword`.
//  3. Só entra quem tem a senha certa e está `active`. E-mail desconhecido, senha errada, convidado e
//     desativado (mesmo com a senha certa) recebem a mesma resposta, `401 {"error":"E-mail ou senha
//     inválidos"}`, e contam como falha no bloqueio. Contar o desativado como sucesso zeraria as falhas
//     e revelaria que a senha dele está certa.
//  4. Grava o novo estado (`registerAttempt`; sucesso apaga a linha) e, no sucesso, a sessão. A 5ª
//     falha ainda recebe 401; a partir da 6ª tentativa em 15 min, 429.
//
//  U+0000 no e-mail ou na senha: o `loginSchema` aceita (um 422 faria a tentativa diferente de uma
//  senha errada), e a rota recusa a tentativa sem procurar o usuário. O Postgres não aceita NUL num
//  parâmetro de texto (22021, que viraria 500), nenhum e-mail gravado tem NUL, e nenhuma senha
//  gravada tem NUL (shared/validation.ts e auth/password.ts: o HMAC do scrypt completa a senha com
//  zeros, e "senha" e "senha\0" dariam a mesma chave). O caminho é o do e-mail desconhecido: um
//  scrypt de produção em `verifyAgainstDummy`, uma falha registrada e o mesmo 401. O bloqueio vale
//  igual: a linha de `login_throttle` usa U+FFFD no lugar do NUL (`throttleKey`), então um e-mail com
//  NUL também chega ao 429 na 6ª tentativa, como qualquer e-mail desconhecido, e uma senha com NUL
//  conta como falha do e-mail digitado.
//  Depois do COMMIT, se o hash da senha tem custo diferente de `SCRYPT_COST` (`needsRehash`), ele é
//  refeito com a senha que acabou de conferir. Falha aí só vai ao log: o login já valeu.
//
// A resposta do login é a mesma do `GET /api/me`, mais o cookie `__Host-vs`:
//   { "user": { "id", "name", "email", "role" }, "organization": { "id", "name" } }
//
// Logout revoga a sessão atual (`revoked_at`) e apaga o cookie (204). Sem sessão válida, o pipeline
// já respondeu 401 antes de chegar aqui.
//
// A senha, o e-mail e o token não vão ao log: o pipeline só registra método, rota, status e duração.
import { isBlocked, registerAttempt } from '@visitantes/shared/auth/throttle';
import { emailKey } from '@visitantes/shared/email';
import type { Role } from '@visitantes/shared/policy';
import { hasNul, loginSchema } from '@visitantes/shared/validation';
import { hashPassword, needsRehash, verifyAgainstDummy, verifyPassword } from '../auth/password.ts';
import { clearSessionCookie, isRole, startSession, type AuthSession, type StartedSession } from '../auth/session.ts';
import { getDb } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { httpError, parseOrThrow } from '../errors.ts';
import { json, noContent, type HttpResult } from '../http.ts';
import { errorSummary } from '../log.ts';
import { loadThrottle, saveThrottle } from '../repos/login-throttle.ts';
import { revokeSession } from '../repos/sessions.ts';
import { findUserForLogin, findUserProfile, replacePasswordHash, type LoginUser, type UserProfile } from '../repos/users.ts';
import type { RouteContext, RouteHandler } from '../router.ts';
import { getSecrets } from '../secrets.ts';

/** Corpo de `GET /api/me` e do login com sucesso (o portal lê com `parseMe`, web/src/auth-context.tsx). */
export type MeBody = {
  user: { id: string; name: string; email: string; role: Role };
  organization: { id: string; name: string };
};

export type ActiveUser<U extends UserProfile> = U & { role: Role; status: 'active' };

/** O usuário, se ele pode usar o sistema agora: `active` e com um perfil conhecido. */
export function activeUser<U extends UserProfile>(user: U | null): ActiveUser<U> | null {
  if (user === null || user.status !== 'active' || !isRole(user.role)) return null;
  return user as ActiveUser<U>;
}

/** Corpo do `GET /api/me`; também a resposta do login e do aceite de convite (routes/auth-tokens.ts). */
export function meBody(user: ActiveUser<UserProfile>): MeBody {
  return {
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
    organization: { id: user.organizationId, name: user.organizationName },
  };
}

/**
 * Sessão da rota autenticada. O pipeline já garante que existe. (O `requireSession` de router.ts
 * faria o mesmo, mas importá-lo daqui criaria um ciclo entre router.ts e este arquivo.)
 */
function sessionOf(ctx: RouteContext): AuthSession {
  if (ctx.auth === null) throw httpError.unauthorized();
  return ctx.auth;
}

type LoginOutcome =
  | { kind: 'blocked' }
  | { kind: 'failed' }
  | { kind: 'ok'; user: ActiveUser<LoginUser>; session: StartedSession };

/** `POST /api/auth/login` (pública): `{email, password}`. */
export const login: RouteHandler = async (ctx) => {
  const input = parseOrThrow(loginSchema, ctx.body);
  const key = emailKey(input.email);
  // Nenhuma conta tem NUL no e-mail nem na senha (ver o cabeçalho): falha sem procurar o usuário
  const refused = hasNul(key) || hasNul(input.password);
  const { sessionPepper } = await getSecrets();
  const now = ctx.now;

  const outcome = await withTx(getDb(), async (tx): Promise<LoginOutcome> => {
    const state = await loadThrottle(tx, key);
    if (isBlocked(state, now)) return { kind: 'blocked' };

    const found = refused ? null : await findUserForLogin(tx, key);
    const passwordOk =
      found === null ? await verifyAgainstDummy(input.password) : await verifyPassword(input.password, found.passwordHash);
    const user = passwordOk ? activeUser(found) : null;

    await saveThrottle(tx, key, registerAttempt(state, now, user !== null));
    if (user === null) return { kind: 'failed' };
    const session = await startSession(tx, { userId: user.id, pepper: sessionPepper, now });
    return { kind: 'ok', user, session };
  });

  if (outcome.kind === 'blocked') throw httpError.tooManyRequests();
  if (outcome.kind === 'failed') throw httpError.loginInvalid();

  await upgradePasswordHash(ctx, outcome.user, input.password);
  const result: HttpResult = json(200, meBody(outcome.user));
  return { ...result, cookies: [outcome.session.setCookie] };
};

/** Refaz o hash com o custo atual, se o gravado tem outro custo. Nunca derruba o login. */
async function upgradePasswordHash(ctx: RouteContext, user: LoginUser, password: string): Promise<void> {
  const current = user.passwordHash;
  if (current === null || !needsRehash(current)) return;
  try {
    const fresh = await hashPassword(password);
    await withTx(getDb(), (tx) => replacePasswordHash(tx, { userId: user.id, from: current, to: fresh, now: ctx.now }));
  } catch (error) {
    ctx.log.warn('login: o hash da senha não foi atualizado', { error: errorSummary(error) });
  }
}

/** `POST /api/auth/logout` (autenticada): revoga a sessão atual e apaga o cookie. */
export const logout: RouteHandler = async (ctx) => {
  const session = sessionOf(ctx);
  await withTx(getDb(), (tx) => revokeSession(tx, { sessionId: session.sessionId, now: ctx.now }));
  return { ...noContent(), cookies: [clearSessionCookie()] };
};

/** `GET /api/me` (autenticada): usuário, perfil e organização. */
export const me: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const profile = await withTx(getDb(), (tx) =>
    findUserProfile(tx, { userId: actor.userId, organizationId: actor.orgId }),
  );
  // Removido ou desativado entre a autenticação e esta leitura: o mesmo 401 da sessão inválida.
  const user = activeUser(profile);
  if (user === null) throw httpError.unauthorized();
  return json(200, meBody(user));
};
