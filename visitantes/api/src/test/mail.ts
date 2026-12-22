// Caixa de e-mail dos testes: troca o mailer do SES (mail/ses.ts) por um que guarda as mensagens,
// para que nenhum teste chame a AWS.
//
// Uso num arquivo de teste:
//   const mailbox = useMailbox();           // registra os hooks do vitest
//   it('...', async () => {
//     ...
//     expect(mailbox.messages).toHaveLength(1);
//     const token = linkToken(mailbox.messages[0]!.text, '/convite');
//     mailbox.failWith(new Error('SES fora do ar'));   // próximo envio falha (MailSendError)
//   });
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { setMailer, type MailMessage } from '../mail/ses.ts';

export type Mailbox = {
  /** Mensagens entregues, na ordem. Esvaziada antes de cada teste. */
  readonly messages: MailMessage[];
  /** Faz os próximos envios falharem com `error` (`null` volta a entregar). Volta a `null` antes de cada teste. */
  failWith(error: unknown): void;
};

/** Registra os hooks: troca o mailer no `beforeAll`, esvazia no `beforeEach` e volta ao SES no `afterAll`. */
export function useMailbox(): Mailbox {
  const messages: MailMessage[] = [];
  let failure: unknown = null;
  beforeAll(() => {
    setMailer(async (message) => {
      if (failure !== null) throw failure;
      messages.push(message);
    });
  });
  beforeEach(() => {
    messages.length = 0;
    failure = null;
  });
  afterAll(() => {
    setMailer(null);
  });
  return {
    messages,
    failWith(error) {
      failure = error;
    },
  };
}

/** Token do link `<origem><path>#t=<token>` no texto, ou `undefined`. */
export function linkToken(text: string, path: '/convite' | '/redefinir-senha'): string | undefined {
  const escaped = path.replace(/[/-]/g, (c) => `\\${c}`);
  return new RegExp(`https://[^\\s/]+${escaped}#t=([A-Za-z0-9_-]+)`).exec(text)?.[1];
}
