// Regras puras da página de relatórios: dados dos gráficos a partir do `Report` da API, opções dos
// filtros e resumo dos filtros para o estado vazio.
import type { Report, ReportResponsibleRow } from '@visitantes/shared/reports/compute';
import type { Period } from '@visitantes/shared/reports/periods';
import type { UserStatus } from '@visitantes/shared/users';
import { writeBoardQuery } from '../board/board-query';
import type { TagJson, WorkflowJson } from '../board/types';
import { chartColor } from './chart-colors';
import { periodLabel } from './format';
import type { ReportFilters } from './report-query';

const byName = new Intl.Collator('pt-BR', { sensitivity: 'base' });

export type StageBar = { stageId: string; label: string; count: number; fill: string };

/** Etapas de um workflow no gráfico de visitantes por etapa (Req. 13.8). */
export type StageGroup = { workflowId: string; name: string; archived: boolean; stages: StageBar[]; total: number };

/** Nome de um workflow que não está na lista (por exemplo, a lista não carregou). */
export const UNKNOWN_WORKFLOW = 'Workflow';
export const DELETED_STAGE = 'Etapa excluída';

/**
 * Visitantes por etapa agrupados por workflow, na ordem da lista de workflows (ativos e depois os
 * arquivados, como a API manda), e as etapas na ordem da API (posição). Sem workflow escolhido, a
 * API lista as etapas de todos; com um, só as dele.
 */
export function stageGroups(report: Report, workflows: readonly WorkflowJson[]): StageGroup[] {
  const order = new Map(workflows.map((w, i) => [w.id, i]));
  const byId = new Map(workflows.map((w) => [w.id, w]));
  const colors = new Map(workflows.flatMap((w) => w.stages.map((s) => [s.id, s.color] as const)));
  const groups = new Map<string, StageGroup>();
  for (const stage of report.visitorsByStage) {
    let group = groups.get(stage.workflowId);
    if (group === undefined) {
      const workflow = byId.get(stage.workflowId);
      group = {
        workflowId: stage.workflowId,
        name: workflow?.name ?? UNKNOWN_WORKFLOW,
        archived: workflow !== undefined && workflow.archived_at !== null,
        stages: [],
        total: 0,
      };
      groups.set(stage.workflowId, group);
    }
    group.stages.push({ stageId: stage.stageId, label: stage.name, count: stage.count, fill: chartColor(colors.get(stage.stageId)) });
    group.total += stage.count;
  }
  const position = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  return [...groups.values()].sort(
    (a, b) => position(a.workflowId) - position(b.workflowId) || (a.workflowId < b.workflowId ? -1 : a.workflowId > b.workflowId ? 1 : 0),
  );
}

export type DurationBar = { stageId: string; label: string; averageDays: number; movements: number; fill: string };

/**
 * Tempo médio por etapa de origem (Req. 13.14). Quando as etapas são de mais de um workflow (sem
 * workflow escolhido), o nome leva o workflow entre parênteses, porque os nomes se repetem.
 */
export function stageDurations(report: Report, workflows: readonly WorkflowJson[]): DurationBar[] {
  const stageInfo = new Map(
    workflows.flatMap((w) => w.stages.map((s) => [s.id, { workflow: w.name, workflowId: w.id, color: s.color }] as const)),
  );
  // Etapas excluídas não têm workflow conhecido e não contam como "outro workflow".
  const workflowIds = new Set(report.averageDaysByStage.flatMap((d) => stageInfo.get(d.stageId)?.workflowId ?? []));
  const several = workflowIds.size > 1;
  return report.averageDaysByStage.map((d) => {
    const info = stageInfo.get(d.stageId);
    const name = d.name ?? DELETED_STAGE;
    return {
      stageId: d.stageId,
      label: several && info !== undefined ? `${name} (${info.workflow})` : name,
      averageDays: d.averageDays,
      movements: d.movements,
      fill: chartColor(info?.color),
    };
  });
}

/** Nome da linha da tabela por Responsável. */
export function responsibleRowName(row: Pick<ReportResponsibleRow, 'userId' | 'name'>): string {
  if (row.userId === null) return 'Sem responsável';
  return row.name ?? 'Usuário removido';
}

export type ResponsibleOption = { id: string; label: string };

const STATUS_SUFFIX: Record<UserStatus, string> = { active: '', invited: ' (convidado)', deactivated: ' (desativado)' };

/**
 * Opções do filtro de Responsável (só Gestor): todos os usuários da Organização, inclusive
 * convidados e desativados, porque o relatório de um período antigo pode ter trabalho deles.
 */
export function responsibleOptions(users: readonly { id: string; name: string; status: UserStatus }[]): ResponsibleOption[] {
  return [...users]
    .sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((u) => ({ id: u.id, label: `${u.name}${STATUS_SUFFIX[u.status]}` }));
}

/** Tags do filtro: o catálogo por nome e, no fim, as escolhidas na URL que não estão nele. */
export function tagFilterOptions(catalog: readonly TagJson[], selected: readonly string[]): TagJson[] {
  const known = [...catalog].sort((a, b) => byName.compare(a.name, b.name));
  const ids = new Set(known.map((t) => t.id));
  const missing = selected.filter((id) => !ids.has(id)).map((id) => ({ id, name: 'Tag não encontrada', color: 'slate' }));
  return [...known, ...missing];
}

export type FilterSummaryItem = { label: string; value: string };

/** Filtros em uso, em texto, para o estado vazio (Req. 13.17). */
export function filterSummary(
  filters: ReportFilters,
  period: Period | null,
  lists: { workflows: readonly WorkflowJson[]; tags: readonly TagJson[]; responsibles?: readonly ResponsibleOption[] | undefined },
): FilterSummaryItem[] {
  const items: FilterSummaryItem[] = [{ label: 'Período', value: period === null ? '—' : periodLabel(period) }];
  const workflow = filters.workflowId === null ? null : lists.workflows.find((w) => w.id === filters.workflowId);
  items.push({
    label: 'Workflow',
    value: filters.workflowId === null ? 'Todos' : (workflow?.name ?? 'Workflow não encontrado'),
  });
  const tagNames = filters.tagIds.map((id) => lists.tags.find((t) => t.id === id)?.name ?? 'Tag não encontrada');
  items.push({ label: 'Tags', value: tagNames.length === 0 ? 'Todas' : tagNames.join(', ') });
  if (lists.responsibles !== undefined) {
    const responsible = lists.responsibles.find((u) => u.id === filters.responsibleId);
    items.push({
      label: 'Responsável',
      value: filters.responsibleId === null ? 'Todos' : (responsible?.label ?? 'Responsável não encontrado'),
    });
  }
  return items;
}

/**
 * Link do quadro com "Somente atrasados" e os mesmos filtros (workflow, tags e Responsável), para ver
 * a lista dos atrasados. Só existe com um workflow escolhido: o quadro mostra um workflow por vez.
 */
export function overdueBoardLink(filters: ReportFilters): string | null {
  if (filters.workflowId === null) return null;
  const params = writeBoardQuery(new URLSearchParams(), {
    workflowId: filters.workflowId,
    search: '',
    tagIds: filters.tagIds,
    responsibleId: filters.responsibleId ?? undefined,
    onlyOverdue: true,
  });
  return `/?${params.toString()}`;
}
