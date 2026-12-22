// Workflow escolhido e filtros do quadro na query string, para que recarregar a página (ou mandar o
// link) mantenha o que está na tela:
//
//   /?workflow=<id>&busca=ana&tag=<id>&tag=<id>&responsavel=<id>|nenhum&atrasados=1
//
// - `tag` se repete, uma vez por tag escolhida (o card precisa ter qualquer uma delas);
// - `responsavel=nenhum` é "Sem responsável"; ausente é "todos". Só vale para o Gestor (Req. 10.10):
//   a página ignora o parâmetro para o Acolhedor;
// - parâmetros que não são do quadro ficam como estão.
import type { BoardFilter } from '@visitantes/shared/board-filter';

export const BOARD_PARAMS = {
  workflow: 'workflow',
  search: 'busca',
  tag: 'tag',
  responsible: 'responsavel',
  overdue: 'atrasados',
} as const;

/** Valor de `responsavel` para "Sem responsável". */
export const NO_RESPONSIBLE_PARAM = 'nenhum';

export type BoardQuery = {
  workflowId: string | null;
  /** Texto do campo de busca, como digitado. */
  search: string;
  tagIds: string[];
  /** `undefined`: todos; `null`: sem Responsável; id: só os desse usuário. */
  responsibleId: string | null | undefined;
  onlyOverdue: boolean;
};

export type BoardFilters = Omit<BoardQuery, 'workflowId'>;

export const NO_FILTERS: BoardFilters = { search: '', tagIds: [], responsibleId: undefined, onlyOverdue: false };

function text(value: string | null): string {
  return (value ?? '').trim();
}

export function readBoardQuery(params: URLSearchParams): BoardQuery {
  const workflow = text(params.get(BOARD_PARAMS.workflow));
  const responsible = text(params.get(BOARD_PARAMS.responsible));
  const tagIds = [...new Set(params.getAll(BOARD_PARAMS.tag).map(text).filter((id) => id !== ''))];
  return {
    workflowId: workflow === '' ? null : workflow,
    search: params.get(BOARD_PARAMS.search) ?? '',
    tagIds,
    responsibleId: responsible === '' ? undefined : responsible === NO_RESPONSIBLE_PARAM ? null : responsible,
    onlyOverdue: params.get(BOARD_PARAMS.overdue) === '1',
  };
}

/** Nova query com o estado do quadro no lugar dos parâmetros dele; os outros parâmetros ficam. */
export function writeBoardQuery(base: URLSearchParams, query: BoardQuery): URLSearchParams {
  const next = new URLSearchParams(base);
  for (const key of Object.values(BOARD_PARAMS)) next.delete(key);
  if (query.workflowId !== null && query.workflowId !== '') next.set(BOARD_PARAMS.workflow, query.workflowId);
  if (query.search.trim() !== '') next.set(BOARD_PARAMS.search, query.search);
  for (const id of query.tagIds) next.append(BOARD_PARAMS.tag, id);
  if (query.responsibleId !== undefined) {
    next.set(BOARD_PARAMS.responsible, query.responsibleId ?? NO_RESPONSIBLE_PARAM);
  }
  if (query.onlyOverdue) next.set(BOARD_PARAMS.overdue, '1');
  return next;
}

export function hasActiveFilters(f: BoardFilters): boolean {
  return f.search.trim() !== '' || f.tagIds.length > 0 || f.responsibleId !== undefined || f.onlyOverdue;
}

/** Filtro do `filterBoard`. Sem `allowResponsible` (Acolhedor), o filtro de Responsável não vale. */
export function toBoardFilter(f: BoardFilters, allowResponsible: boolean): BoardFilter {
  const filter: BoardFilter = { name: f.search, tagIds: f.tagIds, onlyOverdue: f.onlyOverdue };
  if (allowResponsible && f.responsibleId !== undefined) filter.responsibleId = f.responsibleId;
  return filter;
}
