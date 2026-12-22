// Convite de usuário: emissão do token e envio do e-mail (Req. 2.1, 3.4, 4.1, 4.8).
//
// Usado pela criação de usuário e pelo "reenviar convite" (`/api/users`, tarefa 9.1) e pelo CLI
// `create-org` (tarefa 8.7). O uso é sempre em dois passos, porque `withTx` pode repetir a função:
//
//   const { user, invite } = await withTx(db, async (tx) => {
//     const user = await ...;                                   // cria o usuário `invited` (9.1, 8.7)
//     return { user, invite: await issueInvite(tx, { userId: user.id, now }) };
//   });
//   try {
//     await sendInviteEmail({ to: user.email, name: user.name, inviterName, organizationName, token: invite.token });
//   } catch (error) {
//     if (isMailSendError(error)) throw httpError.badGateway(ERROR_MESSAGES.inviteNotSent); // 502 do design
//     throw error;
//   }
//
// `issueInvite` apaga os convites ainda não usados do usuário antes de gravar o novo, então o
// reenvio invalida o link anterior (Req. 4.8). Quem chama confere antes que o usuário está `invited`:
// o aceite (`POST /api/auth/accept-invite`) só ativa conta nessa situação.
//
// `sendInviteEmail` só rejeita com `MailSendError` (falha do SES ou do mailer de teste). O token e o
// link não vão ao log nem à mensagem do erro.
import type { SqlClient } from '../db/client.ts';
import { sendMail } from '../mail/ses.ts';
import { inviteEmail } from '../mail/templates.ts';
import { authLink, issueAuthToken, type IssuedToken } from './auth-tokens.ts';

export { isMailSendError, MailSendError } from '../mail/ses.ts';
export type { IssuedToken } from './auth-tokens.ts';

/** Emite o convite do usuário (válido por 7 dias), invalidando os anteriores. Dentro da transação. */
export function issueInvite(sql: SqlClient, input: { userId: string; now: number }): Promise<IssuedToken> {
  return issueAuthToken(sql, { userId: input.userId, kind: 'invite', now: input.now });
}

export type SendInviteInput = {
  /** E-mail do convidado, como está em `users.email`. */
  to: string;
  /** Nome do convidado. */
  name: string;
  /** Nome do Gestor que convidou; `null` no CLI `create-org` (o convite vem do Operador_Plataforma). */
  inviterName: string | null;
  organizationName: string;
  /** `token` de `issueInvite`, depois do COMMIT. */
  token: string;
  /** Origem do portal no link. Padrão: `ALLOWED_ORIGIN`, ou a de produção. */
  origin?: string;
};

/** Envia o e-mail de convite com o link `/convite#t=<token>`. Rejeita com `MailSendError` se o envio falhar. */
export async function sendInviteEmail(input: SendInviteInput): Promise<void> {
  const link = input.origin === undefined ? authLink('invite', input.token) : authLink('invite', input.token, input.origin);
  await sendMail(
    inviteEmail({
      to: input.to,
      name: input.name,
      inviterName: input.inviterName,
      organizationName: input.organizationName,
      link,
    }),
  );
}
