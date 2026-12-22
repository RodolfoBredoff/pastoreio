// Cartões numéricos do relatório: participantes e novos (Req. 13.7), taxas de retorno, integração e
// desistência (13.11, 13.12), atrasados agora (13.15) e a eficiência dos contatos (13.13).
// As taxas usam 1 casa decimal e "—" quando nenhum visitante chegou no Período (`percent` nulo).
import type { Report } from '@visitantes/shared/reports/compute';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { cohortDetail, formatCount, formatDays, formatPercent } from './format';

type Stat = {
  label: string;
  value: string;
  /** Contagem por trás do valor (por exemplo, "3 de 7 novos visitantes"). */
  detail?: ReactNode;
  /** O que o indicador mede. */
  hint?: string;
};

function StatList({ stats }: { stats: Stat[] }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {stats.map((stat) => (
        <div key={stat.label} data-stat={stat.label} className="min-w-0 rounded-lg border bg-card p-4 text-card-foreground">
          <dt className="text-sm font-medium text-muted-foreground">{stat.label}</dt>
          <dd className="mt-1 text-2xl font-semibold tabular-nums">{stat.value}</dd>
          {stat.detail === undefined ? null : <dd className="mt-1 text-sm">{stat.detail}</dd>}
          {stat.hint === undefined ? null : <dd className="mt-1 text-xs text-muted-foreground">{stat.hint}</dd>}
        </div>
      ))}
    </dl>
  );
}

export function OverviewCards({ report, overdueLink }: { report: Report; overdueLink: string | null }) {
  const cohort = report.newVisitors;
  const stats: Stat[] = [
    {
      label: 'Participantes',
      value: formatCount(report.participants),
      hint: 'Visitantes com primeira visita, movimentação ou contato no período',
    },
    { label: 'Novos visitantes', value: formatCount(cohort), hint: 'Primeira visita no período' },
    {
      label: 'Taxa de retorno',
      value: formatPercent(report.returnRate.percent),
      detail: cohortDetail(report.returnRate.count, cohort),
      hint: 'Chegaram à segunda etapa ou além',
    },
    {
      label: 'Taxa de integração',
      value: formatPercent(report.integrationRate.percent),
      detail: cohortDetail(report.integrationRate.count, cohort),
      hint: 'Chegaram a uma etapa do tipo concluído',
    },
    {
      label: 'Taxa de desistência',
      value: formatPercent(report.dropoutRate.percent),
      detail: cohortDetail(report.dropoutRate.count, cohort),
      hint: 'Chegaram a uma etapa do tipo encerrado',
    },
    {
      label: 'Atrasados agora',
      value: formatCount(report.overdue),
      ...(overdueLink === null || report.overdue === 0
        ? {}
        : {
            detail: (
              <Link to={overdueLink} className="font-medium text-primary underline-offset-4 hover:underline">
                Ver no quadro
              </Link>
            ),
          }),
      hint: 'Acima do prazo da etapa atual',
    },
  ];
  return <StatList stats={stats} />;
}

export function ContactCards({ report }: { report: Report }) {
  const { total, medianDaysToFirstContact, firstContactWithin7Days } = report.contacts;
  const stats: Stat[] = [
    { label: 'Contatos no período', value: formatCount(total), hint: 'Registros de contato feitos no período' },
    {
      label: 'Mediana até o primeiro contato',
      value: formatDays(medianDaysToFirstContact),
      ...(medianDaysToFirstContact === null ? { detail: 'Nenhum novo visitante do período recebeu contato' } : {}),
      hint: 'Da primeira visita ao primeiro contato, entre os novos visitantes',
    },
    {
      label: 'Primeiro contato em até 7 dias',
      value: formatPercent(firstContactWithin7Days.percent),
      detail: cohortDetail(firstContactWithin7Days.count, report.newVisitors),
      hint: 'Contados da data da primeira visita',
    },
  ];
  return <StatList stats={stats} />;
}
