// Barra de filtros do relatório (Req. 13.4, 13.5): Workflow (todos ou um, com os arquivados num
// grupo), Tags (várias, até `REPORT_MAX_TAGS`), Período (semana, mês, ano com anterior/próximo, ou
// personalizado com datas) e Responsável (só Gestor). Os valores vêm da URL e cada mudança volta para
// ela (report-query.ts); a página refaz a consulta.
import type { Period, PeriodPreset } from '@visitantes/shared/reports/periods';
import { parseInput, REPORT_MAX_TAGS, reportQuerySchema } from '@visitantes/shared/validation';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { cn } from '../../lib/cn';
import { IconChevronLeft, IconChevronRight } from '../board/board-icons';
import { colorClasses } from '../board/colors';
import type { TagJson, WorkflowJson } from '../board/types';
import { IconChevronDown, IconTag } from '../icons';
import { Button } from '../ui/button';
import { Input, Label } from '../ui/input';
import { Select } from '../ui/select';
import { periodLabel } from './format';
import type { ResponsibleOption } from './report-model';
import { changePreset, containsDate, shiftPeriod, type FilterError, type FilterField, type ReportFilters } from './report-query';

export const PRESET_LABELS: Record<PeriodPreset, string> = {
  week: 'Semana',
  month: 'Mês',
  year: 'Ano',
  custom: 'Personalizado',
};

const PREVIOUS_LABELS: Record<Exclude<PeriodPreset, 'custom'>, string> = {
  week: 'Semana anterior',
  month: 'Mês anterior',
  year: 'Ano anterior',
};
const NEXT_LABELS: Record<Exclude<PeriodPreset, 'custom'>, string> = {
  week: 'Próxima semana',
  month: 'Próximo mês',
  year: 'Próximo ano',
};
const CURRENT_LABELS: Record<Exclude<PeriodPreset, 'custom'>, string> = {
  week: 'Esta semana',
  month: 'Este mês',
  year: 'Este ano',
};

/** Datas aceitas pela API (`PERIOD_MIN_YEAR`–`PERIOD_MAX_YEAR`). */
const MIN_DATE = '1900-01-01';
const MAX_DATE = '2100-12-31';

export type ReportFilterBarProps = {
  filters: ReportFilters;
  /** Período resolvido dos filtros, ou `null` se as datas forem inválidas. */
  period: Period | null;
  today: string;
  workflows: readonly WorkflowJson[];
  tagOptions: readonly TagJson[];
  /** Só para o Gestor. Ausente, o filtro de Responsável não aparece (Req. 13.5). */
  responsibleOptions?: readonly ResponsibleOption[] | undefined;
  /** Erro de validação (da URL ou um 422 da API) para marcar o filtro correspondente. */
  error: FilterError | null;
  /** Id do elemento com a mensagem do erro, para o `aria-describedby` do filtro marcado. */
  errorId: string;
  canClear: boolean;
  onChange: (next: ReportFilters) => void;
  onClear: () => void;
};

export function ReportFilterBar({
  filters,
  period,
  today,
  workflows,
  tagOptions,
  responsibleOptions,
  error,
  errorId,
  canClear,
  onChange,
  onClear,
}: ReportFilterBarProps) {
  const invalid = (field: FilterField) =>
    error?.field === field ? ({ 'aria-invalid': true, 'aria-describedby': errorId } as const) : {};
  const active = workflows.filter((w) => w.archived_at === null);
  const archived = workflows.filter((w) => w.archived_at !== null);
  const missingWorkflow = filters.workflowId !== null && !workflows.some((w) => w.id === filters.workflowId);
  const missingResponsible =
    responsibleOptions !== undefined &&
    filters.responsibleId !== null &&
    !responsibleOptions.some((u) => u.id === filters.responsibleId);

  return (
    <div role="search" aria-label="Filtros do relatório" className="flex flex-wrap items-start gap-2">
      <Select
        aria-label="Workflow"
        containerClassName="w-full sm:w-60"
        value={filters.workflowId ?? ''}
        onChange={(e) => onChange({ ...filters, workflowId: e.target.value === '' ? null : e.target.value })}
        {...invalid('workflow')}
      >
        <option value="">Todos os workflows</option>
        {active.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
        {archived.length === 0 ? null : (
          <optgroup label="Arquivados">
            {archived.map((w) => (
              <option key={w.id} value={w.id}>
                {`${w.name} (arquivado)`}
              </option>
            ))}
          </optgroup>
        )}
        {missingWorkflow ? <option value={filters.workflowId ?? ''}>Workflow não encontrado</option> : null}
      </Select>
      <TagFilter
        options={tagOptions}
        selected={filters.tagIds}
        onChange={(tagIds) => onChange({ ...filters, tagIds })}
        invalidProps={invalid('tags')}
      />
      {responsibleOptions === undefined ? null : (
        <Select
          aria-label="Responsável"
          containerClassName="w-full sm:w-60"
          value={filters.responsibleId ?? ''}
          onChange={(e) => onChange({ ...filters, responsibleId: e.target.value === '' ? null : e.target.value })}
          {...invalid('responsible')}
        >
          <option value="">Todos os responsáveis</option>
          {responsibleOptions.map((u) => (
            <option key={u.id} value={u.id}>
              {u.label}
            </option>
          ))}
          {missingResponsible ? <option value={filters.responsibleId ?? ''}>Responsável não encontrado</option> : null}
        </Select>
      )}
      <PeriodFilter filters={filters} period={period} today={today} onChange={onChange} invalid={invalid} />
      {canClear ? (
        <Button variant="ghost" onClick={onClear}>
          Limpar filtros
        </Button>
      ) : null}
    </div>
  );
}

type InvalidProps = { 'aria-invalid'?: true; 'aria-describedby'?: string };

function PeriodFilter({
  filters,
  period,
  today,
  onChange,
  invalid,
}: {
  filters: ReportFilters;
  period: Period | null;
  today: string;
  onChange: (next: ReportFilters) => void;
  invalid: (field: FilterField) => InvalidProps;
}) {
  const preset = filters.preset;
  return (
    <div className="flex w-full flex-wrap items-start gap-2 sm:w-auto">
      <Select
        aria-label="Período"
        containerClassName="w-full sm:w-40"
        value={preset}
        onChange={(e) => onChange(changePreset(filters, e.target.value as PeriodPreset, period))}
        {...invalid('period')}
      >
        {(Object.keys(PRESET_LABELS) as PeriodPreset[]).map((p) => (
          <option key={p} value={p}>
            {PRESET_LABELS[p]}
          </option>
        ))}
      </Select>
      {preset === 'custom' ? (
        <CustomRange
          // Remonta quando as datas da URL mudam (por exemplo, "Limpar filtros" ou voltar no navegador).
          key={`${filters.from ?? ''}|${filters.to ?? ''}`}
          from={filters.from}
          to={filters.to}
          invalid={invalid}
          onApply={(from, to) => onChange({ ...filters, from, to })}
        />
      ) : (
        <PresetNavigation filters={filters} preset={preset} period={period} today={today} onChange={onChange} />
      )}
    </div>
  );
}

function PresetNavigation({
  filters,
  preset,
  period,
  today,
  onChange,
}: {
  filters: ReportFilters;
  preset: Exclude<PeriodPreset, 'custom'>;
  period: Period | null;
  today: string;
  onChange: (next: ReportFilters) => void;
}) {
  const previous = period === null ? null : shiftPeriod(filters, period, -1, today);
  const next = period === null ? null : shiftPeriod(filters, period, 1, today);
  const isCurrent = period !== null && containsDate(period, today);
  return (
    <div className="flex w-full min-w-0 items-center gap-1 sm:w-auto">
      <Button
        variant="outline"
        size="icon"
        className="shrink-0"
        aria-label={PREVIOUS_LABELS[preset]}
        disabled={previous === null}
        onClick={() => (previous === null ? undefined : onChange(previous))}
      >
        <IconChevronLeft />
      </Button>
      <span className="min-w-0 flex-1 truncate px-2 text-center text-sm font-medium sm:w-56 sm:flex-none">
        {period === null ? 'Período inválido' : periodLabel(period)}
      </span>
      <Button
        variant="outline"
        size="icon"
        className="shrink-0"
        aria-label={NEXT_LABELS[preset]}
        disabled={next === null}
        onClick={() => (next === null ? undefined : onChange(next))}
      >
        <IconChevronRight />
      </Button>
      {isCurrent ? null : (
        <Button variant="ghost" size="sm" className="shrink-0" onClick={() => onChange({ ...filters, ref: null })}>
          {CURRENT_LABELS[preset]}
        </Button>
      )}
    </div>
  );
}

/**
 * Datas do período personalizado. Ficam num rascunho até "Aplicar", que valida com o mesmo esquema da
 * API (data inicial e final obrigatórias, a inicial antes ou igual à final, anos de 1900 a 2100).
 */
function CustomRange({
  from,
  to,
  invalid,
  onApply,
}: {
  from: string | null;
  to: string | null;
  invalid: (field: FilterField) => InvalidProps;
  onApply: (from: string, to: string) => void;
}) {
  const [draftFrom, setDraftFrom] = useState(from ?? '');
  const [draftTo, setDraftTo] = useState(to ?? '');
  const [error, setError] = useState<{ message: string; field: 'from' | 'to' | null } | null>(null);
  const fromId = useId();
  const toId = useId();
  const errorId = useId();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input: Record<string, string> = { preset: 'custom' };
    if (draftFrom !== '') input['from'] = draftFrom;
    if (draftTo !== '') input['to'] = draftTo;
    const result = parseInput(reportQuerySchema, input);
    if (!result.ok || result.data.from === undefined || result.data.to === undefined) {
      const field = result.ok ? null : result.field === 'from' || result.field === 'to' ? result.field : null;
      setError({ message: result.ok ? 'Período inválido' : result.message, field });
      return;
    }
    setError(null);
    onApply(result.data.from, result.data.to);
  };

  const fieldProps = (field: 'from' | 'to'): InvalidProps =>
    error !== null && (error.field === field || error.field === null)
      ? { 'aria-invalid': true, 'aria-describedby': errorId }
      : error === null
        ? invalid(field)
        : {};

  return (
    <form onSubmit={submit} noValidate aria-label="Período personalizado" className="flex w-full flex-wrap items-end gap-2 sm:w-auto">
      <div className="grid min-w-0 flex-1 gap-1 sm:w-40 sm:flex-none">
        <Label htmlFor={fromId}>De</Label>
        <Input
          id={fromId}
          type="date"
          min={MIN_DATE}
          max={MAX_DATE}
          value={draftFrom}
          onChange={(e) => setDraftFrom(e.target.value)}
          {...fieldProps('from')}
        />
      </div>
      <div className="grid min-w-0 flex-1 gap-1 sm:w-40 sm:flex-none">
        <Label htmlFor={toId}>Até</Label>
        <Input
          id={toId}
          type="date"
          min={MIN_DATE}
          max={MAX_DATE}
          value={draftTo}
          onChange={(e) => setDraftTo(e.target.value)}
          {...fieldProps('to')}
        />
      </div>
      <Button type="submit" variant="outline" className="w-full sm:w-auto">
        Aplicar
      </Button>
      {error === null ? null : (
        <p id={errorId} role="alert" className="w-full text-sm text-destructive">
          {error.message}
        </p>
      )}
    </form>
  );
}

/**
 * Seleção múltipla de tags num painel que abre abaixo do botão (Esc ou clique fora fecham), como no
 * quadro. Com `REPORT_MAX_TAGS` escolhidas, as outras ficam desabilitadas (a API recusa mais).
 */
function TagFilter({
  options,
  selected,
  onChange,
  invalidProps,
}: {
  options: readonly TagJson[];
  selected: readonly string[];
  onChange: (tagIds: string[]) => void;
  invalidProps: InvalidProps;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const limitId = useId();
  const count = selected.length;
  const full = count >= REPORT_MAX_TAGS;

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
    <div ref={rootRef} className="relative w-full sm:w-auto" onKeyDown={onKeyDown}>
      <Button
        ref={buttonRef}
        variant="outline"
        className={cn('w-full sm:w-auto', invalidProps['aria-invalid'] === true && 'border-destructive')}
        aria-expanded={open}
        aria-controls={panelId}
        aria-describedby={invalidProps['aria-describedby']}
        onClick={() => setOpen((o) => !o)}
      >
        <IconTag />
        Tags
        {count > 0 ? (
          <>
            <span aria-hidden="true" className="rounded-full bg-primary px-1.5 text-[11px] leading-4 text-primary-foreground">
              {count}
            </span>{' '}
            <span className="sr-only">{count === 1 ? '(1 selecionada)' : `(${count} selecionadas)`}</span>
          </>
        ) : null}
        <IconChevronDown className="opacity-60" />
      </Button>
      {open ? (
        <div
          id={panelId}
          className="absolute left-0 top-full z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-md border bg-background p-2 shadow-lg"
        >
          <fieldset aria-describedby={full ? limitId : undefined}>
            <legend className="sr-only">Filtrar por tags</legend>
            {options.length === 0 ? (
              <p className="px-2 py-1.5 text-sm text-muted-foreground">Nenhuma tag cadastrada.</p>
            ) : (
              <div className="max-h-64 space-y-0.5 overflow-y-auto">
                {options.map((tag) => {
                  const checked = selected.includes(tag.id);
                  return (
                    <label
                      key={tag.id}
                      className={cn(
                        'flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm',
                        !checked && full ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-muted',
                      )}
                    >
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={checked}
                        disabled={!checked && full}
                        onChange={(e) => toggle(tag.id, e.target.checked)}
                      />
                      <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full', colorClasses(tag.color).dot)} />
                      <span className="truncate">{tag.name}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </fieldset>
          {full ? (
            <p id={limitId} className="px-2 pt-1 text-xs text-muted-foreground">
              {`Máximo de ${REPORT_MAX_TAGS} tags.`}
            </p>
          ) : null}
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
