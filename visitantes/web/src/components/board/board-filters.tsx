// Barra de busca e filtros do quadro (Req. 10.9, 10.10): nome, tags (qualquer uma das escolhidas),
// Responsável (só para o Gestor, com "Sem responsável") e "Somente atrasados". Quem aplica os filtros
// é o `filterBoard` do shared, na página.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '../../lib/cn';
import { IconChevronDown, IconTag } from '../icons';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { IconSearch } from './board-icons';
import { hasActiveFilters, NO_RESPONSIBLE_PARAM, type BoardFilters } from './board-query';
import { colorClasses } from './colors';
import type { TagJson, UserOption } from './types';

export type BoardFilterBarProps = {
  filters: BoardFilters;
  onChange: (patch: Partial<BoardFilters>) => void;
  onClear: () => void;
  tagOptions: readonly TagJson[];
  /** Atrasados no quadro inteiro, sem os outros filtros. */
  overdueCount: number;
  /** Só para o Gestor. Ausente, o filtro de Responsável não aparece (Req. 10.10). */
  responsibleOptions?: readonly UserOption[] | undefined;
};

function responsibleValue(id: string | null | undefined): string {
  if (id === undefined) return '';
  return id ?? NO_RESPONSIBLE_PARAM;
}

export function BoardFilterBar({ filters, onChange, onClear, tagOptions, overdueCount, responsibleOptions }: BoardFilterBarProps) {
  const showResponsible = responsibleOptions !== undefined;
  const active = hasActiveFilters(showResponsible ? filters : { ...filters, responsibleId: undefined });
  const selectedResponsible = responsibleValue(filters.responsibleId);
  const missingResponsible =
    showResponsible &&
    selectedResponsible !== '' &&
    selectedResponsible !== NO_RESPONSIBLE_PARAM &&
    !responsibleOptions.some((u) => u.id === selectedResponsible);

  return (
    <div role="search" aria-label="Filtros do quadro" className="flex flex-wrap items-center gap-2">
      <div className="relative w-full sm:w-56">
        <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          aria-label="Buscar por nome"
          placeholder="Buscar por nome"
          autoComplete="off"
          maxLength={200}
          className="pl-8"
          value={filters.search}
          onChange={(e) => onChange({ search: e.target.value })}
        />
      </div>

      {showResponsible ? (
        <Select
          aria-label="Responsável"
          containerClassName="w-full sm:w-56"
          value={selectedResponsible}
          onChange={(e) => {
            const value = e.target.value;
            onChange({ responsibleId: value === '' ? undefined : value === NO_RESPONSIBLE_PARAM ? null : value });
          }}
        >
          <option value="">Todos os responsáveis</option>
          <option value={NO_RESPONSIBLE_PARAM}>Sem responsável</option>
          {responsibleOptions.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name}
            </option>
          ))}
          {missingResponsible ? <option value={selectedResponsible}>Responsável não encontrado</option> : null}
        </Select>
      ) : null}

      <TagFilter options={tagOptions} selected={filters.tagIds} onChange={(tagIds) => onChange({ tagIds })} />

      <label className="flex h-9 items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={filters.onlyOverdue}
          onChange={(e) => onChange({ onlyOverdue: e.target.checked })}
        />
        Somente atrasados{' '}
        <span className="text-muted-foreground tabular-nums">({overdueCount})</span>
      </label>

      {active ? (
        <Button variant="ghost" size="sm" onClick={onClear}>
          Limpar filtros
        </Button>
      ) : null}
    </div>
  );
}

/** Seleção múltipla de tags num painel que abre abaixo do botão (Esc ou clique fora fecham). */
function TagFilter({
  options,
  selected,
  onChange,
}: {
  options: readonly TagJson[];
  selected: readonly string[];
  onChange: (tagIds: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const count = selected.length;

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || !open) return;
    e.stopPropagation();
    setOpen(false);
    buttonRef.current?.focus();
  };

  const toggle = (id: string, on: boolean) => {
    onChange(on ? [...selected, id] : selected.filter((t) => t !== id));
  };

  return (
    <div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
      <Button
        ref={buttonRef}
        variant="outline"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        <IconTag />
        Tags
        {count > 0 ? (
          <>
            <span aria-hidden="true" className="rounded-full bg-primary px-1.5 text-[11px] leading-4 text-primary-foreground">
              {count}
            </span>
            {' '}
            <span className="sr-only">{count === 1 ? '(1 selecionada)' : `(${count} selecionadas)`}</span>
          </>
        ) : null}
        <IconChevronDown className="opacity-60" />
      </Button>
      {open ? (
        <div
          id={panelId}
          className={cn(
            'absolute left-0 top-full z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-md border bg-background p-2 shadow-lg',
            'sm:left-auto sm:right-0',
          )}
        >
          <fieldset>
            <legend className="sr-only">Filtrar por tags</legend>
            {options.length === 0 ? (
              <p className="px-2 py-1.5 text-sm text-muted-foreground">Nenhuma tag cadastrada.</p>
            ) : (
              <div className="max-h-64 space-y-0.5 overflow-y-auto">
                {options.map((tag) => (
                  <label key={tag.id} className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-muted">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={selected.includes(tag.id)}
                      onChange={(e) => toggle(tag.id, e.target.checked)}
                    />
                    <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full', colorClasses(tag.color).dot)} />
                    <span className="truncate">{tag.name}</span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          {count > 0 ? (
            <Button variant="ghost" size="sm" className="mt-1 w-full" onClick={() => onChange([])}>
              Limpar tags
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
