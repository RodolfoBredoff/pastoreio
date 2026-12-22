// Selo de uma tag com a cor da paleta (Req. 8.3, 8.6).
import { cn } from '../../lib/cn';
import { colorClasses } from './colors';
import type { TagJson } from './types';

export function TagBadge({ tag, className }: { tag: Pick<TagJson, 'name' | 'color'>; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center truncate rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4',
        colorClasses(tag.color).badge,
        className,
      )}
    >
      {tag.name}
    </span>
  );
}
