// Campo de texto e rótulo no estilo do Pastoreio. No celular a fonte fica em 16 px (`text-base`)
// para o iOS não dar zoom ao focar; a partir de `md` volta a `text-sm`, como na v1.
import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

export const FIELD_CLASS =
  'w-full rounded-md border border-input bg-transparent text-base shadow-xs transition-colors md:text-sm ' +
  'placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ' +
  'disabled:cursor-not-allowed disabled:opacity-50 ' +
  'aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive';

export function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return <input type={type} className={cn(FIELD_CLASS, 'flex h-9 px-3 py-1', className)} {...props} />;
}

export function Label({ className, ...props }: ComponentProps<'label'>) {
  return <label className={cn('text-sm font-medium leading-none', className)} {...props} />;
}
