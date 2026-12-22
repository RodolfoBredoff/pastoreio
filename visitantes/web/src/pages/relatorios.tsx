// Relatórios (design, "Relatórios (`computeReport`)" e "Portal_Visitantes"; Req. 13.1, 13.4, 13.5,
// 13.7–13.17), para Gestor e Acolhedor. A API calcula tudo no escopo do perfil; a página só mostra.
//
// - Filtros de Workflow, Tags, Período e Responsável (só Gestor) guardados na URL com os nomes da API
//   (components/reports/report-query.ts), validados com o mesmo esquema dela antes de consultar.
//   Cada mudança troca a URL (`replace`) e refaz `GET /api/reports`, cancelando o pedido anterior.
// - O Acolhedor não vê o filtro de Responsável nem a tabela por Responsável, e a página nunca manda
//   `responsible_id` por ele (a API responderia 403).
// - Cartões, gráficos (`recharts`, só neste pedaço carregado sob demanda) e o estado vazio.
// - Opções do filtro de Responsável: `GET /api/users` (todos os usuários da Organização, inclusive
//   convidados e desativados, que a API aceita no filtro), e não `/api/users/assignable` (só os ativos).
import { todayInSaoPaulo } from '@visitantes/shared/dates';
import { useId, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { useAuth } from '../auth-context';
import { LoadError } from '../components/board/board-notices';
import type { TagJson, WorkflowJson } from '../components/board/types';
import { useResource } from '../components/board/use-resource';
import { PageHeader } from '../components/page-header';
import { PageLoading } from '../components/page-loading';
import { ReportFilterBar } from '../components/reports/report-filters';
import {
  filterSummary,
  overdueBoardLink,
  responsibleOptions,
  tagFilterOptions,
  type ResponsibleOption,
} from '../components/reports/report-model';
import {
  DEFAULT_FILTERS,
  fieldOf,
  hasActiveFilters,
  periodOf,
  readFilters,
  reportRequest,
  writeFilters,
  type FilterError,
  type ReportFilters,
} from '../components/reports/report-query';
import { ACOLHEDOR_SCOPE, EmptyReport, FilterErrorNotice, PeriodRange, ReportView } from '../components/reports/report-view';
import { useReport } from '../components/reports/use-report';
import { parseUserList } from '../components/users/user-types';
import { cn } from '../lib/cn';

const NO_WORKFLOWS: readonly WorkflowJson[] = [];
const NO_TAGS: readonly TagJson[] = [];

/** Opções de Responsável a partir de `GET /api/users`; corpo inesperado fica sem opções. */
function parseResponsibles(data: unknown): ResponsibleOption[] {
  if (data === undefined) return [];
  try {
    return responsibleOptions(parseUserList(data));
  } catch {
    return [];
  }
}

export default function RelatoriosPage() {
  const { role } = useAuth();
  const isGestor = role === 'gestor';
  const [params, setParams] = useSearchParams();
  const today = todayInSaoPaulo(new Date());
  const filters = readFilters(params, isGestor);
  const request = reportRequest(params, { allowResponsible: isGestor, today });
  const report = useReport(request.ok ? request.query : null);

  const workflows = useResource<{ workflows: WorkflowJson[] }>('/api/workflows');
  const catalog = useResource<{ tags: TagJson[] }>('/api/tags');
  const users = useResource<unknown>(isGestor ? '/api/users' : null);
  const workflowList = workflows.data?.workflows ?? NO_WORKFLOWS;
  const tagList = catalog.data?.tags ?? NO_TAGS;
  const responsibles = useMemo(() => (isGestor ? parseResponsibles(users.data) : undefined), [isGestor, users.data]);

  const errorId = useId();
  const period = request.ok ? request.period : periodOf(filters, today);
  const canClear = hasActiveFilters(filters);
  const update = (next: ReportFilters) => setParams(writeFilters(params, next), { replace: true });
  const clear = () => update(DEFAULT_FILTERS);

  // Erro de um filtro: da validação da URL ou um 422 da API (com o campo, quando ela informa).
  const apiError = report.status === 'error' ? report.error : null;
  const filterError: FilterError | null = !request.ok
    ? request.error
    : apiError !== null && apiError.status === 422
      ? { message: apiError.message, field: fieldOf(apiError.field) }
      : null;

  let content;
  if (filterError !== null) {
    content = <FilterErrorNotice id={errorId} message={filterError.message} onClear={canClear ? clear : undefined} />;
  } else if (apiError !== null) {
    content = <LoadError message={apiError.message} onRetry={report.reload} />;
  } else if (report.report === undefined) {
    content = <PageLoading />;
  } else {
    const shown = report.report;
    content = (
      <div aria-busy={report.stale || undefined} className={cn('space-y-6 transition-opacity', report.stale && 'opacity-60')}>
        <PeriodRange period={shown.period} />
        {shown.empty ? (
          <EmptyReport
            summary={filterSummary(filters, period, { workflows: workflowList, tags: tagList, responsibles })}
            isGestor={isGestor}
            onClear={canClear ? clear : undefined}
          />
        ) : (
          <ReportView
            report={shown}
            workflows={workflowList}
            singleWorkflowSelected={filters.workflowId !== null}
            overdueLink={overdueBoardLink(filters)}
            showResponsibleTable={isGestor}
          />
        )}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="Relatórios"
        description={
          isGestor
            ? 'Indicadores e gráficos do acompanhamento dos visitantes.'
            : `Indicadores e gráficos do seu acompanhamento. ${ACOLHEDOR_SCOPE}`
        }
      />
      <div className="mt-6 min-w-0 space-y-6">
        <ReportFilterBar
          filters={filters}
          period={period}
          today={today}
          workflows={workflowList}
          tagOptions={tagFilterOptions(tagList, filters.tagIds)}
          responsibleOptions={responsibles}
          error={filterError}
          errorId={errorId}
          canClear={canClear}
          onChange={update}
          onClear={clear}
        />
        {content}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {report.stale ? 'Atualizando o relatório…' : ''}
      </p>
    </>
  );
}
