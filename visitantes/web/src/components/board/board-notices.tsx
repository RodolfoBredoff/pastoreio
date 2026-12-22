// Avisos do quadro: erro de carga, estado vazio e erro de movimentação.
import type { ReactNode } from 'react';
import { IconAlert, IconX } from '../icons';
import { Button } from '../ui/button';
import type { MoveError } from './use-board';

export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
    >
      <span className="flex min-w-0 items-center gap-2">
        <IconAlert className="size-4 shrink-0" />
        {message}
      </span>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Tentar de novo
      </Button>
    </div>
  );
}

export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="space-y-3 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
      <p>{children}</p>
      {action === undefined ? null : <div className="flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

/**
 * Erro de movimentação (Req. 10.6): fica fixo no canto da tela, porque a resposta pode chegar com a
 * página rolada, acima do menu inferior no celular. `role="alert"` faz o leitor de tela anunciar.
 */
export function MoveErrorToast({ error, onDismiss }: { error: MoveError; onDismiss: () => void }) {
  return (
    <div
      role="alert"
      className="fixed inset-x-4 bottom-20 z-50 flex items-start gap-3 rounded-md border border-destructive/40 bg-background px-4 py-3 text-sm shadow-lg lg:inset-x-auto lg:bottom-6 lg:right-6 lg:w-96"
    >
      <IconAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
      <p className="min-w-0 flex-1">
        <strong className="font-semibold">{`Não foi possível mover ${error.visitorName}.`}</strong> {error.message}
      </p>
      <Button variant="ghost" size="icon" className="-my-2 -mr-2 shrink-0" aria-label="Fechar aviso" onClick={onDismiss}>
        <IconX />
      </Button>
    </div>
  );
}
