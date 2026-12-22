// Peças das páginas públicas de autenticação (login, convite, esqueci a senha, redefinir senha).
//
// - `PageIntro`: título (`h1`) e explicação curta.
// - `Field`: rótulo, campo, dica e erro ligados por `htmlFor` e `aria-describedby`; com erro, o campo
//   fica `aria-invalid`. Quem usa o `Field` põe o foco no primeiro campo com erro.
// - `Callout`: aviso de erro (`role="alert"`) ou de confirmação (`role="status"`) que recebe o foco ao
//   aparecer, para o leitor de tela ler logo e o teclado continuar dali. Para o mesmo erro ser
//   anunciado de novo, as páginas tiram o aviso no início de cada envio e o põem de volta na resposta.
import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { IconAlert, IconCheckCircle } from './icons';
import { Input, Label } from './ui/input';

export function PageIntro({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="space-y-1">
      <h1 className="text-xl font-semibold">{title}</h1>
      {children ? <p className="text-sm text-muted-foreground">{children}</p> : null}
    </div>
  );
}

type FieldProps = Omit<ComponentProps<'input'>, 'id' | 'aria-invalid' | 'aria-describedby'> & {
  label: string;
  /** Texto de ajuda embaixo do campo. */
  hint?: string | undefined;
  /** Mensagem de erro do campo; marca `aria-invalid`. */
  error?: string | null | undefined;
};

export function Field({ label, hint, error, className, ...input }: FieldProps) {
  const id = useId();
  const hintId = `${id}-dica`;
  const errorId = `${id}-erro`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ');
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        {...input}
      />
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

type CalloutProps = {
  tone: 'error' | 'success';
  title: string;
  children?: ReactNode;
};

export function Callout({ tone, title, children }: CalloutProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const isError = tone === 'error';
  const Icon = isError ? IconAlert : IconCheckCircle;
  return (
    <div
      ref={ref}
      role={isError ? 'alert' : 'status'}
      tabIndex={-1}
      className={cn(
        'flex gap-3 rounded-md border px-3 py-2.5 text-sm focus:outline-none',
        isError ? 'border-destructive/40 bg-destructive/10' : 'border-primary/30 bg-primary/10',
      )}
    >
      <Icon className={cn('mt-0.5 size-4 shrink-0', isError ? 'text-destructive' : 'text-primary')} />
      <div className="min-w-0 space-y-1 break-words">
        <p className={cn('font-medium', isError ? 'text-destructive' : 'text-foreground')}>{title}</p>
        {children ? <div className="space-y-1 text-foreground/80">{children}</div> : null}
      </div>
    </div>
  );
}

/** Classe dos links de texto (por exemplo, "Esqueci minha senha"). */
export const TEXT_LINK_CLASS =
  'rounded-sm font-medium text-primary underline-offset-4 hover:underline ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
