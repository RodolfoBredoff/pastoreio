// Envio de e-mail pelo Amazon SES (API v2): convites e redefinição de senha (Req. 3.6, 4.1, 4.8).
//
// Mensagem simples (`Content.Simple`), com corpo em texto e em HTML, tudo em UTF-8. O remetente vem
// de `SES_FROM_ADDRESS` (visitantes/infra/api.tf). A role da Lambda só pode chamar `ses:SendEmail`
// na identidade `skillia.click` com esse From (condição `ses:FromAddress`), então o From vai sem
// nome de exibição, só o endereço.
//
// O envio passa por um `Mailer` trocável (`setMailer`): os testes capturam as mensagens sem chamar a
// AWS (test/mail.ts). Sem troca, o mailer padrão é o do SES, criado na primeira mensagem.
//
// Falha no envio vira `MailSendError`, com mensagem fixa e o erro original em `cause`. Quem chama
// distingue a falha do e-mail de outras (a criação de usuário da tarefa 9.1 responde 502). Nada daqui
// vai ao log: o corpo da mensagem tem o link com o token, e o destinatário é dado pessoal (Req. 16.3).
//
// Enquanto a conta do SES estiver no sandbox, só destinatários verificados recebem; os outros dão erro
// do SES, que chega aqui como `MailSendError`.
import { SendEmailCommand, SESv2Client, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';

/** Remetente aceito pela role da Lambda (variável `ses_from_address` do Terraform). */
export const DEFAULT_FROM_ADDRESS = 'nao-responder@skillia.click';

/** Uma mensagem, já com os textos prontos (mail/templates.ts). */
export type MailMessage = {
  to: string;
  subject: string;
  /** Corpo em texto puro. */
  text: string;
  /** Corpo em HTML, com os valores do usuário já escapados. */
  html: string;
};

/** Entrega uma mensagem. Rejeita se o envio falhar. */
export type Mailer = (message: MailMessage) => Promise<void>;

/** Falha ao enviar e-mail. A mensagem é fixa; o erro original fica em `cause`. */
export class MailSendError extends Error {
  constructor(cause: unknown) {
    super('mail: o e-mail não foi enviado', { cause });
    this.name = 'MailSendError';
  }
}

/** `true` se o erro veio de `sendMail`. */
export function isMailSendError(error: unknown): error is MailSendError {
  return error instanceof MailSendError;
}

/** `SES_FROM_ADDRESS` da Lambda, ou `DEFAULT_FROM_ADDRESS` se a variável estiver vazia. */
export function fromAddressFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const value = env['SES_FROM_ADDRESS']?.trim();
  return value ? value : DEFAULT_FROM_ADDRESS;
}

/** O que o mailer do SES usa do cliente (os testes passam um cliente falso, sem rede). */
export type SesClient = Pick<SESv2Client, 'send'>;

/** Entrada do `SendEmailCommand` para a mensagem: From, um destinatário, assunto e os dois corpos em UTF-8. */
export function sendEmailInput(from: string, message: MailMessage): SendEmailCommandInput {
  return {
    FromEmailAddress: from,
    Destination: { ToAddresses: [message.to] },
    Content: {
      Simple: {
        Subject: { Data: message.subject, Charset: 'UTF-8' },
        Body: {
          Text: { Data: message.text, Charset: 'UTF-8' },
          Html: { Data: message.html, Charset: 'UTF-8' },
        },
      },
    },
  };
}

/**
 * Mailer do SES. O From padrão vem de `SES_FROM_ADDRESS`, lido na hora de cada envio. O cliente é
 * criado no primeiro envio (região de `AWS_REGION`, na Lambda a da função) e reaproveitado.
 */
export function createSesMailer(options: { from?: string; client?: SesClient } = {}): Mailer {
  let client = options.client;
  return async (message) => {
    client ??= new SESv2Client({});
    await client.send(new SendEmailCommand(sendEmailInput(options.from ?? fromAddressFromEnv(), message)));
  };
}

let override: Mailer | null = null;
let ses: Mailer | undefined;

/** Troca o mailer (testes). `null` volta ao SES. */
export function setMailer(mailer: Mailer | null): void {
  override = mailer;
}

/** Envia pelo mailer atual. Qualquer falha vira `MailSendError`. */
export async function sendMail(message: MailMessage): Promise<void> {
  const mailer = override ?? (ses ??= createSesMailer());
  try {
    await mailer(message);
  } catch (error) {
    throw new MailSendError(error);
  }
}
