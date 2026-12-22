// Confirmação antes de uma ação (por exemplo, excluir), no formato do `confirm-dialog.tsx` do Pastoreio.
// `role="alertdialog"`, foco inicial em Cancelar e sem fechar no clique fora.
// Se `onConfirm` falhar, o diálogo continua aberto e mostra a mensagem do erro (ApiError em português).
// Enquanto `onConfirm` roda, Esc e Cancelar não fecham.
import { useRef, useState } from 'react';
import { errorMessage } from '../../api-client';
import { IconAlert, IconCheckCircle } from '../icons';
import { Button } from './button';
import { Dialog } from './dialog';

export type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void | Promise<void>;
  isDestructive?: boolean;
};

export function ConfirmDialog(props: ConfirmDialogProps) {
  if (!props.open) return null;
  // Montado só quando aberto: o erro e o carregamento recomeçam a cada abertura.
  return <OpenConfirmDialog {...props} />;
}

function OpenConfirmDialog({
  onOpenChange,
  title,
  description,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  onConfirm,
  isDestructive = false,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const requestClose = (open: boolean) => {
    if (!open && busy) return;
    onOpenChange(open);
  };

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
      return;
    }
    setBusy(false);
    onOpenChange(false);
  };

  return (
    <Dialog
      open
      onOpenChange={requestClose}
      role="alertdialog"
      title={
        <span className="flex items-center gap-3">
          <span
            className={
              isDestructive
                ? 'flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive'
                : 'flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary'
            }
          >
            {isDestructive ? <IconAlert className="size-5" /> : <IconCheckCircle className="size-5" />}
          </span>
          {title}
        </span>
      }
      description={description}
      initialFocus={cancelRef}
      closeOnBackdropClick={false}
      hideCloseButton
      className="max-w-md"
      footer={
        <>
          <Button ref={cancelRef} variant="outline" onClick={() => requestClose(false)} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={isDestructive ? 'destructive' : 'default'} onClick={() => void confirm()} isLoading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {error === null ? null : (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </Dialog>
  );
}
