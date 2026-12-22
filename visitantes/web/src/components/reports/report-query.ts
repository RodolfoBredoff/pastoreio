// Filtros do relatório na query string (Req. 13.4, 13.5), com os mesmos nomes de `GET /api/reports`,
// para que recarregar ou mandar o link mantenha o que está na tela e a validação seja a da API:
//
//   /relatorios?workflow_id=<id>&tag_ids=<id>&tag_ids=<id>&responsible_id=<id>
//              &preset=week|month|year|custom&ref=AAAA-MM-DD&from=AAAA-MM-DD&to=AAAA-MM-DD
//
// - `preset` ausente é `month` (o padrão da API) e não é escrito;
// - `ref` ausente é o Período atual (hoje em São Paulo). Ao navegar para um Período que contém hoje,
//   `ref` sai da URL; nos outros, guarda o primeiro dia do Período;
// - `from` e `to` só existem em `custom`; `ref` só nos outros;
// - `responsible_id` só vale para o Gestor: para o Acolhedor é ignorado e nunca vai para a API (ela
//   responderia 403);
// - parâmetros que não são do relatório ficam como estão.
//
// A validação é a mesma da API (`reportQueryInput` e `reportQuerySchema` do shared), então um link
// com filtro inválido mostra a mensagem do campo em vez de mandar a consulta.
import { addDays, resolvePeriod, type Period, type PeriodPreset } from '@visitantes/shared/reports/periods';
import {
  parseInput,
  REPORT_PERIOD_PRESETS,
  REPORT_QUERY_KEYS,
  reportQueryInput,
  reportQuerySchema,
} from '@visitantes/shared/validation';

/** Filtros como aparecem na tela (lidos da URL, mesmo que inválidos). */
export type ReportFilters = {
  workflowId: string | null;
  tagIds: string[];
  /** Só Gestor. */
  responsibleId: string | null;
  preset: PeriodPreset;
  /** Data de referência dos presets semana, mês e ano; `null` é o Período atual. */
  ref: string | null;
  /** Só no personalizado. */
  from: string | null;
  to: string | null;
};

export const DEFAULT_FILTERS: ReportFilters = {
  workflowId: null,
  tagIds: [],
  responsibleId: null,
  preset: 'month',
  ref: null,
  from: null,
  to: null,
};

/** Consulta de `GET /api/reports` (o `api-client` repete a chave de `tag_ids`). */
export type ReportApiQuery = {
  preset: PeriodPreset;
  workflow_id?: string;
  tag_ids?: string[];
  responsible_id?: string;
  ref?: string;
  from?: string;
  to?: string;
};

/** Filtro da tela ligado a um campo da consulta, para marcar o controle com erro. */
export type FilterField = 'workflow' | 'tags' | 'responsible' | 'period' | 'from' | 'to';

export type FilterError = { message: string; field: FilterField | null };

export type ReportRequest =
  | { ok: true; query: ReportApiQuery; period: Period }
  | { ok: false; error: FilterError };

/** Campo da consulta (`tag_ids.0`, `from`, …) → filtro da tela. */
export function fieldOf(path: string | null | undefined): FilterField | null {
  switch (path?.split('.')[0]) {
    case 'workflow_id':
      return 'workflow';
    case 'tag_ids':
      return 'tags';
    case 'responsible_id':
      return 'responsible';
    case 'preset':
    case 'ref':
      return 'period';
    case 'from':
      return 'from';
    case 'to':
      return 'to';
    default:
      return null;
  }
}

function isPreset(value: string | null): value is PeriodPreset {
  return value !== null && (REPORT_PERIOD_PRESETS as readonly string[]).includes(value);
}

function first(params: URLSearchParams, key: string): string | null {
  return (
    params
      .getAll(key)
      .map((v) => v.trim())
      .find((v) => v !== '') ?? null
  );
}

/** Filtros da tela a partir da URL. Sem `allowResponsible` (Acolhedor), `responsible_id` é ignorado. */
export function readFilters(params: URLSearchParams, allowResponsible: boolean): ReportFilters {
  const preset = first(params, 'preset');
  const tagIds = params
    .getAll('tag_ids')
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter((v) => v !== '');
  return {
    workflowId: first(params, 'workflow_id'),
    tagIds: [...new Set(tagIds)],
    responsibleId: allowResponsible ? first(params, 'responsible_id') : null,
    preset: isPreset(preset) ? preset : 'month',
    ref: first(params, 'ref'),
    from: first(params, 'from'),
    to: first(params, 'to'),
  };
}

/** Nova query com os filtros no lugar dos parâmetros do relatório; os outros parâmetros ficam. */
export function writeFilters(base: URLSearchParams, filters: ReportFilters): URLSearchParams {
  const next = new URLSearchParams(base);
  for (const key of REPORT_QUERY_KEYS) next.delete(key);
  if (filters.workflowId !== null) next.set('workflow_id', filters.workflowId);
  for (const id of filters.tagIds) next.append('tag_ids', id);
  if (filters.responsibleId !== null) next.set('responsible_id', filters.responsibleId);
  if (filters.preset !== 'month') next.set('preset', filters.preset);
  if (filters.preset === 'custom') {
    if (filters.from !== null) next.set('from', filters.from);
    if (filters.to !== null) next.set('to', filters.to);
  } else if (filters.ref !== null) {
    next.set('ref', filters.ref);
  }
  return next;
}

/** `true` se algum filtro é diferente do padrão (Período atual do mês, sem outros filtros). */
export function hasActiveFilters(filters: ReportFilters): boolean {
  return (
    filters.workflowId !== null ||
    filters.tagIds.length > 0 ||
    filters.responsibleId !== null ||
    filters.preset !== 'month' ||
    filters.ref !== null
  );
}

/**
 * Consulta da API a partir da URL, validada com o esquema da API. Nos presets semana, mês e ano,
 * `ref` vai sempre explícita (hoje em São Paulo quando ausente), para o Período da tela e o da
 * resposta serem o mesmo até na virada do dia.
 */
export function reportRequest(
  params: URLSearchParams,
  { allowResponsible, today }: { allowResponsible: boolean; today: string },
): ReportRequest {
  const raw = reportQueryInput(params);
  if (!allowResponsible) delete raw['responsible_id'];
  const parsed = parseInput(reportQuerySchema, raw);
  if (!parsed.ok) return { ok: false, error: { message: parsed.message, field: fieldOf(parsed.field) } };
  const q = parsed.data;
  const query: ReportApiQuery = { preset: q.preset };
  if (q.workflow_id !== undefined) query.workflow_id = q.workflow_id;
  if (q.tag_ids !== undefined && q.tag_ids.length > 0) query.tag_ids = q.tag_ids;
  if (allowResponsible && q.responsible_id !== undefined) query.responsible_id = q.responsible_id;
  if (q.preset === 'custom') {
    if (q.from !== undefined) query.from = q.from;
    if (q.to !== undefined) query.to = q.to;
  } else {
    query.ref = q.ref ?? today;
  }
  try {
    return { ok: true, query, period: resolvePeriod(q.preset, query.ref ?? today, q.from, q.to) };
  } catch (error) {
    // O esquema já confere as datas; isto é só defesa.
    const message = error instanceof Error ? error.message : 'Período inválido';
    return { ok: false, error: { message, field: q.preset === 'custom' ? 'from' : 'period' } };
  }
}

/** Período dos filtros da tela, ou `null` se as datas forem inválidas. */
export function periodOf(filters: ReportFilters, today: string): Period | null {
  try {
    return resolvePeriod(filters.preset, filters.ref ?? today, filters.from ?? undefined, filters.to ?? undefined);
  } catch {
    return null;
  }
}

/** `true` se o Período contém `today`. */
export function containsDate(period: Period, date: string): boolean {
  return period.from <= date && date <= period.to;
}

/**
 * Troca o tipo de Período. Para o personalizado, começa com as datas do Período que está na tela;
 * saindo do personalizado, volta ao Período atual.
 */
export function changePreset(filters: ReportFilters, preset: PeriodPreset, current: Period | null): ReportFilters {
  if (preset === filters.preset) return filters;
  if (preset === 'custom') {
    return { ...filters, preset, ref: null, from: current?.from ?? null, to: current?.to ?? null };
  }
  return { ...filters, preset, ref: filters.preset === 'custom' ? null : filters.ref, from: null, to: null };
}

/**
 * Filtros do Período anterior (`-1`) ou seguinte (`1`) nos presets semana, mês e ano, ou `null` se
 * não houver (personalizado, ou fora dos anos aceitos).
 */
export function shiftPeriod(filters: ReportFilters, current: Period, direction: -1 | 1, today: string): ReportFilters | null {
  if (filters.preset === 'custom') return null;
  try {
    const anchor = direction < 0 ? addDays(current.from, -1) : addDays(current.to, 1);
    const target = resolvePeriod(filters.preset, anchor);
    return { ...filters, ref: containsDate(target, today) ? null : target.from };
  } catch {
    return null;
  }
}
