// Lista do catálogo de tags: a tag como aparece nos cards do quadro (selo colorido com o nome), o nome
// da cor e as ações Editar e Excluir. No celular, as ações descem para a linha de baixo.
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';
import { COLOR_CLASSES, COLOR_LABELS } from './tag-colors';
import type { Tag } from './tag-types';

export function TagChip({ tag, className }: { tag: Tag; className?: string }) {
  const colors = COLOR_CLASSES[tag.color];
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-md px-2.5 py-0.5 text-sm font-medium',
        colors.badge,
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', colors.swatch)} />
      <span className="min-w-0 break-words">{tag.name}</span>
    </span>
  );
}

export type TagListProps = {
  tags: readonly Tag[];
  onEdit: (tag: Tag) => void;
  onDelete: (tag: Tag) => void;
};

export function TagList({ tags, onEdit, onDelete }: TagListProps) {
  return (
    <ul aria-label="Tags" className="mt-6 divide-y rounded-lg border">
      {tags.map((tag) => (
        <li key={tag.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-4" data-tag-id={tag.id}>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <TagChip tag={tag} />
            <span className="text-xs text-muted-foreground">
              <span className="sr-only">Cor: </span>
              {COLOR_LABELS[tag.color]}
            </span>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" aria-label={`Editar ${tag.name}`} onClick={() => onEdit(tag)}>
              Editar
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              aria-label={`Excluir ${tag.name}`}
              onClick={() => onDelete(tag)}
            >
              Excluir
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}
