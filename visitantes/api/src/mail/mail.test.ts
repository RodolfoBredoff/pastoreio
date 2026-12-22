// Textos dos e-mails (mail/templates.ts) e montagem do envio pelo SES (mail/ses.ts), sem rede: o
// cliente do SES é trocado por um que só guarda o comando.
import type { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { afterEach, describe, expect, it } from 'vitest';
import { createSesMailer, fromAddressFromEnv, isMailSendError, sendMail, setMailer, type MailMessage } from './ses.ts';
import { durationText, escapeHtml, inviteEmail, oneLine, resetEmail } from './templates.ts';

const LINK = 'https://visitantes.skillia.click/convite#t=AbC-_123';

describe('inviteEmail', () => {
  it('cita quem convidou, a organização, o link e o prazo de 7 dias', () => {
    const m = inviteEmail({ to: 'ana@x.org', name: 'Ana', inviterName: 'Marta', organizationName: 'Igreja da Paz', link: LINK });
    expect(m.to).toBe('ana@x.org');
    expect(m.subject).toBe('Convite para o Visitantes (Igreja da Paz)');
    expect(m.text).toContain('Olá, Ana!');
    expect(m.text).toContain('Você recebeu um convite de Marta para usar o Visitantes na organização Igreja da Paz.');
    expect(m.text).toContain(LINK);
    expect(m.text).toContain('O link vale por 7 dias e só pode ser usado uma vez.');
    expect(m.html).toContain(`href="${LINK}"`);
    expect(m.html).toContain('lang="pt-BR"');
  });

  it('escapa no HTML os nomes vindos do usuário e tira quebras de linha do assunto e do texto', () => {
    const m = inviteEmail({
      to: 'a@x.org',
      name: '<b>Ana</b>',
      inviterName: 'Marta "M" & Cia',
      organizationName: "Igreja <script>alert('x')</script>\r\nBcc: alguem@x.org",
      link: LINK,
    });
    expect(m.html).not.toContain('<script>');
    expect(m.html).not.toContain('<b>Ana</b>');
    expect(m.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(m.html).toContain('Marta &quot;M&quot; &amp; Cia');
    expect(m.html).toContain('&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;');
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.subject).toBe("Convite para o Visitantes (Igreja <script>alert('x')</script> Bcc: alguem@x.org)");
    expect(m.text).toContain("organização Igreja <script>alert('x')</script> Bcc: alguem@x.org.");
  });
});

describe('resetEmail', () => {
  it('tem o link, o prazo de 1 hora e o aviso para ignorar se não foi a pessoa', () => {
    const link = 'https://visitantes.skillia.click/redefinir-senha#t=xyz';
    const m = resetEmail({ to: 'b@x.org', name: 'Bruno', link });
    expect(m.subject).toBe('Redefinição de senha do Visitantes');
    expect(m.text).toContain('Olá, Bruno!');
    expect(m.text).toContain(link);
    expect(m.text).toContain('O link vale por 1 hora e só pode ser usado uma vez.');
    expect(m.text).toContain('Se não foi você, ignore este e-mail. Sua senha continua a mesma.');
    expect(m.html).toContain(`href="${link}"`);
  });
});

describe('helpers dos textos', () => {
  it('escapeHtml, oneLine e durationText', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
    expect(oneLine(' Igreja\n\tda   Paz\u2028 ')).toBe('Igreja da Paz');
    expect([durationText(7 * 86_400_000), durationText(86_400_000), durationText(3_600_000), durationText(7_200_000)]).toEqual([
      '7 dias',
      '1 dia',
      '1 hora',
      '2 horas',
    ]);
  });
});

describe('mailer do SES', () => {
  const message: MailMessage = { to: 'c@x.org', subject: 'Assunto', text: 'Texto', html: '<p>Texto</p>' };

  it('manda From, um destinatário, assunto e os dois corpos em UTF-8', async () => {
    const sent: SendEmailCommand[] = [];
    const mailer = createSesMailer({
      from: 'nao-responder@skillia.click',
      client: { send: (async (command: SendEmailCommand) => void sent.push(command)) as never },
    });
    await mailer(message);
    expect(sent.map((c) => c.input)).toEqual([
      {
        FromEmailAddress: 'nao-responder@skillia.click',
        Destination: { ToAddresses: ['c@x.org'] },
        Content: {
          Simple: {
            Subject: { Data: 'Assunto', Charset: 'UTF-8' },
            Body: { Text: { Data: 'Texto', Charset: 'UTF-8' }, Html: { Data: '<p>Texto</p>', Charset: 'UTF-8' } },
          },
        },
      },
    ]);
  });

  it('o From vem de SES_FROM_ADDRESS, com o endereço de produção como padrão', () => {
    expect(fromAddressFromEnv({ SES_FROM_ADDRESS: ' outro@skillia.click ' })).toBe('outro@skillia.click');
    expect(fromAddressFromEnv({})).toBe('nao-responder@skillia.click');
  });

  describe('sendMail', () => {
    afterEach(() => setMailer(null));

    it('usa o mailer trocado e transforma a falha em MailSendError, com o erro original em cause', async () => {
      const delivered: MailMessage[] = [];
      setMailer(async (m) => void delivered.push(m));
      await sendMail(message);
      expect(delivered).toEqual([message]);

      const cause = new Error('Throttling');
      setMailer(async () => {
        throw cause;
      });
      const error = await sendMail(message).catch((e: unknown) => e);
      expect(isMailSendError(error)).toBe(true);
      expect(error).toMatchObject({ message: 'mail: o e-mail não foi enviado', cause });
    });
  });
});
