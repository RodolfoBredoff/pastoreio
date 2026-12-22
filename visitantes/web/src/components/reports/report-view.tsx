// Conteúdo do relatório: cartões, gráficos e tabela por Responsável, ou o estado vazio (Req. 13.17).
import type { Report } from '@visitantes/shared/reports/compute';
import type { Period } from '@visitantes/shared/reports/periods';
import { useMemo } from 'react';
import type { WorkflowJson } from '../board/types';
import { IconAlert } from '../icons';
import { Button } from '../ui/button';
import { formatDate } from './format';
import { ContactCards, OverviewCards } from './report-cards';
import { DurationsChart, MovementsChart, NewVisitorsChart, StagesChart } from './report-charts';
import { stageDurations, stageGroups, type FilterSummaryItem } from './report-model';
import { ResponsibleTable } from './responsible-table';

export const ACOLHEDOR_SCOPE =
  'Você vê os visitantes atribuídos a você e os contatos e movimentações que você registrou.';

export function ReportView({
  report,
  workflows,
  singleWorkflowSelected,
  overdueLink,
  showResponsibleTable,
}: {
  report: Report;
  workflows: readonly WorkflowJson[];
  /** Há um workflow escolhido no filtro. */
  singleWorkflowSelected: boolean;
  overdueLink: string | null;
  /** Só Gestor (Req. 13.16). */
  showResponsibleTable: boolean;
}) {
  const groups = useMemo(() => stageGroups(report, workflows), [report, workflows]);
  const durations = useMemo(() => stageDurations(report, workflows), [report, workflows]);
  return (
    <div className="space-y-8">
      <section aria-labelledby="relatorio-visao-geral" className="space-y-3">
        <h2 id="relatorio-visao-geral" className="text-lg font-semibold">
          Visão geral
        </h2>
        <OverviewCards report={report} overdueLink={overdueLink} />
      </section>
      <section aria-labelledby="relatorio-contatos" className="space-y-3">
        <h2 id="relatorio-contatos" className="text-lg font-semibold">
          Eficiência dos contatos
        </h2>
        <ContactCards report={report} />
      </section>
      <section aria-labelledby="relatorio-graficos" className="space-y-3">
        <h2 id="relatorio-graficos" className="text-lg font-semibold">
          Gráficos
        </h2>
        <div className="grid gap-4 lg:grid-cols-2">
          <NewVisitorsChart report={report} />
          <MovementsChart report={report} />
          <StagesChart groups={groups} singleWorkflow={singleWorkflowSelected && groups.length <= 1} />
          <DurationsChart durations={durations} />
        </div>
      </section>
      {showResponsibleTable && report.byResponsible !== null ? <ResponsibleTable rows={report.byResponsible} /> : null}
    </div>
  );
}

/** Linha com as datas exatas do Período, acima do relatório. */
export function PeriodRange({ period }: { period: Period }) {
  return (
    <p className="text-sm text-muted-foreground">
      {period.from === period.to
        ? `Dados de ${formatDate(period.from)}.`
        : `Dados de ${formatDate(period.from)} a ${formatDate(period.to)}.`}
    </p>
  );
}

/** Estado vazio (Req. 13.17): nenhum visitante, contato ou movimentação para os filtros. */
export function EmptyReport({
  summary,
  isGestor,
  onClear,
}: {
  summary: readonly FilterSummaryItem[];
  isGestor: boolean;
  /** Ausente quando os filtros já são os padrão. */
  onClear?: (() => void) | undefined;
}) {
  return (
    <div className="space-y-4 rounded-lg border border-dashed p-6 text-center sm:p-8">
      <p className="font-medium">Nenhum dado encontrado para os filtros escolhidos.</p>
      <dl className="mx-auto grid max-w-md grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-left text-sm">
        {summary.map((item) => (
          <div key={item.label} className="contents">
            <dt className="text-muted-foreground">{item.label}</dt>
            <dd className="min-w-0 break-words">{item.value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-muted-foreground">
        Escolha outro período ou remova filtros para ver os indicadores.
        {isGestor ? null : ` ${ACOLHEDOR_SCOPE}`}
      </p>
      {onClear === undefined ? null : (
        <div className="flex justify-center">
          <Button variant="outline" onClick={onClear}>
            Limpar filtros
          </Button>
        </div>
      )}
    </div>
  );
}

/** Filtros inválidos (na URL ou um 422 da API): mensagem do campo e a opção de limpar. */
export function FilterErrorNotice({
  id,
  message,
  onClear,
}: {
  id: string;
  message: string;
  onClear?: (() => void) | undefined;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
    >
      <span id={id} className="flex min-w-0 items-center gap-2">
        <IconAlert className="size-4 shrink-0" />
        {message}
      </span>
      {onClear === undefined ? null : (
        <Button variant="outline" size="sm" onClick={onClear}>
          Limpar filtros
        </Button>
      )}
    </div>
  );
}
