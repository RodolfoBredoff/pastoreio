// Peças dos formulários em diálogo das páginas do Gestor (`/usuarios` e `/tags`).
// Os campos de texto usam o `Field` de auth-form.tsx; aqui ficam o diálogo com formulário, a seleção
// com rótulo e erro, o aviso de erro do formulário e o foco no primeiro campo com erro.
import { useEffect, useId, type ComponentProps, type FormEvent, type ReactNode, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Label } from '../ui/input';
import { Select } from '../ui/select';

export type FormDialogProps = {
  title: string;
  description: string;
  submitLabel: string;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
};

/**
 * Diálogo aberto com um formulário. O botão de envio fica no rodapé, ligado ao formulário pelo atributo
 * `form`. Enquanto `submitting`, Esc, Fechar e Cancelar não fecham. Não fecha no clique fora, para não
 * perder o que foi digitado.
 */
export function FormDialog({ title, description, submitLabel, submitting, onClose, onSubmit, children }: FormDialogProps) {
  const formId = useId();
  const requestClose = (open: boolean) => {
    if (!open && !submitting) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={requestClose}
      title={title}
      description={description}
      closeOnBackdropClick={false}
      footer={
        <>
          <Button variant="outline" onClick={() => requestClose(false)} disabled={submitting}>
            Cancelar
          </Button>
          <Button type="submit" form={formId} isLoading={submitting}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={onSubmit} className="space-y-4">
        {children}
      </form>
    </Dialog>
  );
}

type SelectFieldProps = Omit<ComponentProps<'select'>, 'id' | 'aria-invalid' | 'aria-describedby'> & {
  label: string;
  hint?: string | undefined;
  error?: string | null | undefined;
};

/** `<select>` com rótulo, dica e erro ligados por `htmlFor` e `aria-describedby`, como o `Field`. */
export function SelectField({ label, hint, error, className, children, ...select }: SelectFieldProps) {
  const id = useId();
  const hintId = `${id}-dica`;
  const errorId = `${id}-erro`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ');
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      <Select
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        {...select}
      >
        {children}
      </Select>
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Erro do formulário que não é de um campo (por exemplo, 409 do último gestor ou falha de rede). */
export function FormError({ message }: { message: string | null }) {
  if (message === null) return null;
  return (
    <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {message}
    </p>
  );
}

/**
 * Depois de renderizar os erros (para o `aria-describedby` já apontar para eles), foca o primeiro
 * campo com erro, na ordem do formulário.
 */
export function useFocusFirstError<K extends string>(
  errors: Partial<Record<K, string>>,
  refs: Record<K, RefObject<HTMLElement | null>>,
  order: readonly K[],
): void {
  useEffect(() => {
    const first = order.find((key) => errors[key] !== undefined);
    if (first !== undefined) refs[first].current?.focus();
    // Só quando os erros mudam: `refs` e `order` não mudam entre renderizações na prática.
  }, [errors]);
}
