import { cn } from '../lib/cn';
import { IconHeart } from './icons';

/** Marca do portal: símbolo e nome. */
export function Brand({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <IconHeart className="size-5" />
      </span>
      <span className="text-lg font-semibold tracking-tight">Visitantes</span>
    </span>
  );
}
