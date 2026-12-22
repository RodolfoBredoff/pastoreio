// Diálogo modal sobre o elemento nativo `<dialog>` com `showModal()`:
// - o navegador põe o diálogo na camada superior e deixa o resto da página inerte;
// - Esc fecha (o evento `cancel` e a tecla são tratados aqui, para o estado continuar controlado);
// - Tab e Shift+Tab ficam presos dentro do diálogo;
// - o foco vai para `initialFocus` (ou o primeiro campo) ao abrir e volta ao elemento anterior ao fechar;
// - título e descrição ligados por `aria-labelledby` e `aria-describedby`.
// Fechado, nada é renderizado: o conteúdo (e o estado dos formulários dentro dele) é desmontado.
// A rolagem da página fica travada pelo CSS (`html:has(dialog[open])` em index.css).
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { IconX } from '../icons';

export type DialogProps = {
  open: boolean;
  /** Chamado com `false` no Esc, no botão Fechar e no clique fora. */
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Botões de ação, alinhados à direita (empilhados no celular). */
  footer?: ReactNode;
  /** Classes do `<dialog>` (por exemplo, `max-w-2xl`). */
  className?: string;
  /** `alertdialog` para confirmações. */
  role?: 'dialog' | 'alertdialog';
  /** Elemento focado ao abrir. Padrão: o primeiro elemento focável do conteúdo. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Padrão `true`. */
  closeOnBackdropClick?: boolean;
  /** Padrão `false`. */
  hideCloseButton?: boolean;
};

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.closest('[inert]') && el.getAttribute('aria-hidden') !== 'true',
  );
}

export function Dialog(props: DialogProps) {
  if (!props.open) return null;
  return <OpenDialog {...props} />;
}

function OpenDialog({
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  role = 'dialog',
  initialFocus,
  closeOnBackdropClick = true,
  hideCloseButton = false,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOnBackdrop = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  // O efeito de abertura roda uma vez, na montagem; o ref é lido nesse momento.
  const initialFocusRef = useRef(initialFocus);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return undefined;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Navegadores sem `showModal` (e o jsdom dos testes): diálogo aberto sem a camada superior.
    const modal = typeof dialog.showModal === 'function';
    if (modal) {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    const target = initialFocusRef.current?.current ?? focusableIn(dialog)[0] ?? dialog;
    target.focus();
    return () => {
      if (modal) {
        if (dialog.open) dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  const close = () => onOpenChange(false);

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') {
      // Sem isto o navegador fecharia o `<dialog>` por conta própria, fora do estado do React.
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const dialog = event.currentTarget;
    const items = focusableIn(dialog);
    const first = items[0];
    const last = items[items.length - 1];
    if (first === undefined || last === undefined) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === dialog || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <dialog
      ref={ref}
      role={role === 'alertdialog' ? 'alertdialog' : undefined}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description === undefined ? undefined : descriptionId}
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={onKeyDown}
      // Clique no fundo: o alvo é o próprio `<dialog>` (o conteúdo ocupa todo o interior dele).
      // Exige que o clique tenha começado no fundo, para não fechar ao arrastar uma seleção de texto.
      onPointerDown={(event) => {
        pressedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (closeOnBackdropClick && pressedOnBackdrop.current && event.target === event.currentTarget) close();
        pressedOnBackdrop.current = false;
      }}
      className={cn(
        'fixed inset-0 m-auto h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto overscroll-contain',
        'rounded-lg border bg-background p-0 text-foreground shadow-lg backdrop:bg-black/80',
        className,
      )}
    >
      <div className="grid gap-4 p-6">
        <header className={cn('flex flex-col gap-1.5 text-left', !hideCloseButton && 'pr-8')}>
          <h2 id={titleId} className="text-lg font-semibold leading-tight tracking-tight">
            {title}
          </h2>
          {description === undefined ? null : (
            <p id={descriptionId} className="text-sm text-muted-foreground">
              {description}
            </p>
          )}
        </header>
        {children}
        {footer === undefined ? null : (
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{footer}</div>
        )}
      </div>
      {hideCloseButton ? null : (
        <button
          type="button"
          aria-label="Fechar"
          onClick={close}
          className="absolute right-4 top-4 rounded-sm p-0.5 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <IconX className="size-4" />
        </button>
      )}
    </dialog>
  );
}
