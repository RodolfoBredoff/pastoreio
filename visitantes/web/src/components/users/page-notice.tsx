// Aviso de resultado das páginas do Gestor (`/usuarios` e `/tags`): confirmação em `role="status"`
// (leitura educada) e erro em `role="alert"` (leitura imediata).
//
// As duas regiões ficam sempre no DOM, vazias quando não há aviso, porque leitores de tela anunciam
// melhor uma mudança dentro de uma região viva que já existia do que uma região nova. O aviso não
// tira o foco de onde a pessoa está (por exemplo, do botão da linha que ela acabou de usar).
// Cada aviso novo tem um `id` diferente: a mesma mensagem duas vezes seguidas é anunciada de novo.
import { cn } from '../../lib/cn';
import { IconAlert, IconCheckCircle, IconX } from '../icons';

export type Notice = { id: number; tone: 'success' | 'error'; message: string };

let nextNoticeId = 1;

export function makeNotice(tone: Notice['tone'], message: string): Notice {
  return { id: nextNoticeId++, tone, message };
}

export function PageNotice({ notice, onDismiss }: { notice: Notice | null; onDismiss: () => void }) {
  return (
    <>
      <div role="status">{notice?.tone === 'success' ? <NoticeBox key={notice.id} notice={notice} onDismiss={onDismiss} /> : null}</div>
      <div role="alert">{notice?.tone === 'error' ? <NoticeBox key={notice.id} notice={notice} onDismiss={onDismiss} /> : null}</div>
    </>
  );
}

function NoticeBox({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  const isError = notice.tone === 'error';
  const Icon = isError ? IconAlert : IconCheckCircle;
  return (
    <div
      className={cn(
        'mt-4 flex items-start gap-3 rounded-md border px-3 py-2.5 text-sm',
        isError ? 'border-destructive/40 bg-destructive/10' : 'border-primary/30 bg-primary/10',
      )}
    >
      <Icon className={cn('mt-0.5 size-4 shrink-0', isError ? 'text-destructive' : 'text-primary')} />
      <p className={cn('min-w-0 flex-1 break-words', isError ? 'font-medium text-destructive' : 'text-foreground')}>
        {notice.message}
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Fechar aviso"
        className="-m-1 shrink-0 rounded-sm p-1 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <IconX className="size-4" />
      </button>
    </div>
  );
}
