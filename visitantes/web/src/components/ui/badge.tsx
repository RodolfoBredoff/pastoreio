// Selo pequeno (perfil, tag, "Atrasado"), com as variantes do Pastoreio.
import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

export const BADGE_VARIANTS = {
  default: 'border-transparent bg-primary text-primary-foreground',
  secondary: 'border-transparent bg-secondary text-secondary-foreground',
  destructive: 'border-transparent bg-destructive text-destructive-foreground',
  outline: 'text-foreground',
} as const;

export type BadgeVariant = keyof typeof BADGE_VARIANTS;

export type BadgeProps = ComponentProps<'span'> & { variant?: BadgeVariant };

export function Badge({ variant = 'default', className, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap',
        BADGE_VARIANTS[variant],
        className,
      )}
      {...props}
    />
  );
}
