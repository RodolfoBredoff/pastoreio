// `POST /api/auth/accept-invite`, `POST /api/auth/forgot` e `POST /api/auth/reset`, todas públicas
// (design, "Autenticação" → "Convite e redefinição" e "Endpoints"; Req. 3.4, 3.5, 3.6, 3.8, 4.8).
//
// Respostas:
// - accept-invite `{token, password}` → 200 com o corpo do `GET /api/me`
//     { "user": { "id", "name", "email", "role" }, "organization": { "id", "name" } }
//   e o cookie `__Host-vs` da sessão nova. A senha é gravada e a conta passa de `invited` a `active`.
// - forgot `{email}` → sempre 202 com `{}`: exista ou não o e-mail, esteja a conta ativa, convidada
//   ou desativada, e mesmo se o SES falhar. Só conta `active` recebe o e-mail de redefinição. Conta
//   `invited` não recebe nada: ela ainda não tem senha e entra pelo convite (o Gestor reenvia,
//   Req. 4.8); a redefinição não ativa conta.
// - reset `{token, password}` → 204 sem corpo e sem abrir sessão (o portal manda para `/login`).
//   Grava a senha nova, marca o token como usado, revoga as sessões abertas do usuário e apaga o
//   cookie de sessão deste navegador.
//
// Erros:
// - 422 do esquema (`acceptInviteSchema`, `forgotPasswordSchema`, `resetPasswordSchema`): senha fora
//   de 8 a 200 caracteres ou com U+0000 ("Senha contém um caractere inválido"), ou token fora do
//   formato do link ("Link inválido ou incompleto", campo `token`). O e-mail do forgot aceita U+0000
//   e responde 202 sem consultar o banco, como a um e-mail desconhecido.
// - 410 para token desconhecido, de outro tipo, já usado, vencido ou invalidado por um mais novo, e
//   para conta que não está na situação exigida (convite só para `invited`, redefinição só para
//   `active`). A mensagem é a mesma em todos os casos, para não revelar qual deles aconteceu:
//   "Este link não é mais válido. Peça um novo convite." / "... Peça uma nova redefinição."
//
// A senha é transformada em hash antes da transação: o scrypt (cerca de 70 ms) não fica dentro do
// `withTx`, que pode repetir. O e-mail da redefinição sai depois do COMMIT, e uma falha no envio só
// vai ao log, sem o token, o link nem o endereço.
import { forgotPasswordSchema, acceptInviteSchema, resetPasswordSchema } from '@visitantes/shared/validation';
import { emailKey } from '@visitantes/shared/email';
import { authLink, consumeAuthToken, issueAuthToken } from '../auth/auth-tokens.ts';
import { hashPassword } from '../auth/password.ts';
import { clearSessionCookie, isRole, startSession } from '../auth/session.ts';
import { getDb } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { ERROR_MESSAGES, httpError, parseOrThrow } from '../errors.ts';
import { json, noContent, type HttpResult } from '../http.ts';
import { errorSummary } from '../log.ts';
import { sendMail } from '../mail/ses.ts';
import { resetEmail } from '../mail/templates.ts';
import { deleteUnusedAuthTokens } from '../repos/auth-tokens.ts';
import { revokeUserSessions } from '../repos/sessions.ts';
import { activateInvitedUser, findUserForLogin, setActiveUserPassword } from '../repos/users.ts';
import type { RouteHandler } from '../router.ts';
import { getSecrets } from '../secrets.ts';
import { activeUser, meBody } from './auth.ts';

const inviteGone = () => httpError.gone(ERROR_MESSAGES.inviteLinkInvalid);
const resetGone = () => httpError.gone(ERROR_MESSAGES.resetLinkInvalid);

/** `POST /api/auth/accept-invite` (pública): define a senha, ativa a conta e abre a sessão. */
export const acceptInvite: RouteHandler = async (ctx) => {
  const input = parseOrThrow(acceptInviteSchema, ctx.body);
  const passwordHash = await hashPassword(input.password);
  const { sessionPepper } = await getSecrets();
  const now = ctx.now;

  const outcome = await withTx(getDb(), async (tx) => {
    const owner = await consumeAuthToken(tx, { token: input.token, kind: 'invite', now });
    if (owner === null) throw inviteGone();
    const user = activeUser({ ...owner, status: 'active' as const });
    // Lançar desfaz a transação: o token não fica marcado como usado
    if (user === null || !(await activateInvitedUser(tx, { userId: owner.id, passwordHash, now }))) throw inviteGone();
    // Convites que sobraram de pedidos simultâneos deixam de valer
    await deleteUnusedAuthTokens(tx, { userId: owner.id, kind: 'invite' });
    const session = await startSession(tx, { userId: owner.id, pepper: sessionPepper, now });
    return { user, session };
  });

  const result: HttpResult = json(200, meBody(outcome.user));
  return { ...result, cookies: [outcome.session.setCookie] };
};

type ResetMail = { to: string; name: string; token: string };

/** `POST /api/auth/forgot` (pública): sempre 202 `{}`; só conta `active` recebe o link. */
export const forgotPassword: RouteHandler = async (ctx) => {
  const input = parseOrThrow(forgotPasswordSchema, ctx.body);
  const key = emailKey(input.email);
  const now = ctx.now;
  // O Postgres não guarda texto com U+0000 (consultar com ele dá 22021 e viraria 500). Nenhum e-mail
  // gravado tem esse caractere, então a resposta é a mesma de um e-mail desconhecido.
  if (key.includes('\u0000')) return json(202, {});

  const mail = await withTx(getDb(), async (tx): Promise<ResetMail | null> => {
    const user = await findUserForLogin(tx, key);
    if (user === null || user.status !== 'active' || !isRole(user.role)) return null;
    const { token } = await issueAuthToken(tx, { userId: user.id, kind: 'reset', now });
    return { to: user.email, name: user.name, token };
  });

  if (mail !== null) {
    try {
      await sendMail(resetEmail({ to: mail.to, name: mail.name, link: authLink('reset', mail.token) }));
    } catch (error) {
      ctx.log.warn('forgot: o e-mail de redefinição não foi enviado', { error: errorSummary(error) });
    }
  }
  return json(202, {});
};

/** `POST /api/auth/reset` (pública): grava a senha nova, usa o token e revoga as sessões. 204. */
export const resetPassword: RouteHandler = async (ctx) => {
  const input = parseOrThrow(resetPasswordSchema, ctx.body);
  const passwordHash = await hashPassword(input.password);
  const now = ctx.now;

  await withTx(getDb(), async (tx) => {
    const owner = await consumeAuthToken(tx, { token: input.token, kind: 'reset', now });
    if (owner === null) throw resetGone();
    // Lançar desfaz a transação: o token não fica marcado como usado
    if (!(await setActiveUserPassword(tx, { userId: owner.id, passwordHash, now }))) throw resetGone();
    // Outros links de redefinição do usuário (pedidos simultâneos) deixam de valer
    await deleteUnusedAuthTokens(tx, { userId: owner.id, kind: 'reset' });
    await revokeUserSessions(tx, { userId: owner.id, now });
  });

  return { ...noContent(), cookies: [clearSessionCookie()] };
};
