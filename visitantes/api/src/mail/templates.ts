// Textos dos e-mails de convite e de redefinição de senha, em português (Req. 3.4, 3.6, 4.1, 4.8).
//
// Cada função devolve a mensagem pronta para `sendMail` (mail/ses.ts): assunto, corpo em texto e
// corpo em HTML. Nomes de pessoas e da organização vêm do usuário: no HTML eles passam por
// `escapeHtml`, e em todo lugar caracteres de controle (quebras de linha inclusive) viram espaço,
// para que um nome não acrescente linhas ao assunto nem ao texto. O link também é escapado no HTML.
//
// Os prazos saem de `TOKEN_TTL_MS` do `shared`: o texto do e-mail acompanha o prazo que a API grava.
import { TOKEN_TTL_MS } from '@visitantes/shared/auth/tokens';
import type { MailMessage } from './ses.ts';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type InviteEmailInput = {
  to: string;
  /** Nome de quem recebe o convite. */
  name: string;
  /** Quem convidou (o Gestor). `null` quando o convite vem do Operador_Plataforma (CLI `create-org`). */
  inviterName: string | null;
  organizationName: string;
  /** `https://<portal>/convite#t=<token>` */
  link: string;
};

export type ResetEmailInput = {
  to: string;
  name: string;
  /** `https://<portal>/redefinir-senha#t=<token>` */
  link: string;
};

/** Escapa `& < > " '` para texto e atributos HTML. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Texto numa linha só: caracteres de controle viram espaço, espaços repetidos viram um. */
export function oneLine(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();
}

/** Prazo por extenso: "7 dias", "1 dia", "1 hora", "2 horas". */
export function durationText(ms: number): string {
  if (ms >= DAY_MS && ms % DAY_MS === 0) {
    const days = ms / DAY_MS;
    return days === 1 ? '1 dia' : `${days} dias`;
  }
  const hours = Math.max(1, Math.round(ms / HOUR_MS));
  return hours === 1 ? '1 hora' : `${hours} horas`;
}

type Paragraph = { text: string; small?: boolean };

/** Monta o texto e o HTML com a mesma estrutura: saudação, parágrafos, botão com o link e avisos. */
function compose(input: {
  to: string;
  subject: string;
  greetingName: string;
  intro: Paragraph[];
  button: string;
  link: string;
  notes: Paragraph[];
}): MailMessage {
  const greeting = `Olá, ${input.greetingName}!`;
  const footer = 'Este é um e-mail automático; não é preciso responder.';

  const text = [
    greeting,
    ...input.intro.map((p) => p.text),
    input.link,
    ...input.notes.map((p) => p.text),
    '--',
    footer,
  ].join('\n\n');

  const p = (para: Paragraph) =>
    para.small === true
      ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#475569;">${escapeHtml(para.text)}</p>`
      : `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;">${escapeHtml(para.text)}</p>`;
  const href = escapeHtml(input.link);
  const html = [
    '<!doctype html>',
    '<html lang="pt-BR">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(input.subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;padding:24px;">',
    p({ text: greeting }),
    ...input.intro.map(p),
    `<p style="margin:0 0 16px;"><a href="${href}" style="display:inline-block;background:#2563eb;color:#ffffff;` +
      `text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:bold;">${escapeHtml(input.button)}</a></p>`,
    '<p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#475569;">Se o botão não funcionar, copie e cole ' +
      `este endereço no navegador:<br><a href="${href}" style="color:#2563eb;word-break:break-all;">${href}</a></p>`,
    ...input.notes.map((n) => p({ ...n, small: true })),
    `<p style="margin:24px 0 0;font-size:12px;color:#94a3b8;">${escapeHtml(footer)}</p>`,
    '</div>',
    '</body>',
    '</html>',
  ].join('\n');

  return { to: input.to, subject: input.subject, text, html };
}

/** Convite: quem convidou, a organização, o link e o prazo de 7 dias. */
export function inviteEmail(input: InviteEmailInput): MailMessage {
  const name = oneLine(input.name);
  const organization = oneLine(input.organizationName);
  const inviter = input.inviterName === null ? '' : oneLine(input.inviterName);
  const validity = durationText(TOKEN_TTL_MS.invite);
  return compose({
    to: input.to,
    subject: `Convite para o Visitantes (${organization})`,
    greetingName: name,
    intro: [
      {
        text:
          inviter === ''
            ? `Você recebeu um convite para usar o Visitantes na organização ${organization}.`
            : `Você recebeu um convite de ${inviter} para usar o Visitantes na organização ${organization}.`,
      },
      { text: 'Para aceitar, abra o link abaixo e crie a sua senha:' },
    ],
    button: 'Aceitar convite',
    link: input.link,
    notes: [
      { text: `O link vale por ${validity} e só pode ser usado uma vez. Se ele expirar, peça um novo convite.` },
      { text: 'Se você não esperava este convite, ignore este e-mail.' },
    ],
  });
}

/** Redefinição de senha: o link, o prazo de 1 hora e "se não foi você, ignore". */
export function resetEmail(input: ResetEmailInput): MailMessage {
  const validity = durationText(TOKEN_TTL_MS.reset);
  return compose({
    to: input.to,
    subject: 'Redefinição de senha do Visitantes',
    greetingName: oneLine(input.name),
    intro: [
      { text: 'Recebemos um pedido para redefinir a senha da sua conta no Visitantes.' },
      { text: 'Para criar uma senha nova, abra o link abaixo:' },
    ],
    button: 'Criar senha nova',
    link: input.link,
    notes: [
      {
        text:
          `O link vale por ${validity} e só pode ser usado uma vez. ` +
          'Ao trocar a senha, as sessões abertas em outros aparelhos são encerradas.',
      },
      { text: 'Se não foi você, ignore este e-mail. Sua senha continua a mesma.' },
    ],
  });
}
