// Gráficos do relatório com `recharts` (SVG): novos visitantes por subperíodo (Req. 13.10),
// movimentações por status (13.9), visitantes por etapa agora (13.8) e tempo médio por etapa (13.14).
//
// Acessibilidade: cada gráfico fica num `<figure>` com o título visível e o desenho em `aria-hidden`
// (sem a camada de teclado do recharts, `accessibilityLayer={false}`); os mesmos números vão numa
// tabela só para leitor de tela (`sr-only`). As barras mostram o valor escrito ao lado, então a
// informação não depende da dica (tooltip) nem da cor.
//
// Largura: `ResponsiveContainer` ocupa a largura do cartão (que tem `min-w-0`), então nada força
// rolagem horizontal a 360 px. No jsdom, sem `ResizeObserver`, o contêiner não desenha o SVG; os
// testes conferem as tabelas.
//
// CSP (`default-src 'self'`, sem `unsafe-inline` para estilos): o recharts não cria `<style>`; os
// estilos que ele usa vão pelo `style` do React (CSSOM), que a CSP permite.
import type { Report } from '@visitantes/shared/reports/compute';
import type { PeriodPreset } from '@visitantes/shared/reports/periods';
import type { MovementStatus } from '@visitantes/shared/types';
import { useId, type ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Line,
  LineChart,
  Rectangle,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type BarShapeProps,
} from 'recharts';
import { AXIS_TEXT_COLOR, CHART_COLORS, GRID_COLOR, PRIMARY_CHART_COLOR, STATUS_COLORS } from './chart-colors';
import {
  formatCount,
  formatDays,
  formatDecimal,
  granularityLabel,
  subperiodLabel,
  subperiodLongLabel,
} from './format';
import type { DurationBar, StageGroup } from './report-model';

export const STATUS_LABELS: Record<MovementStatus, string> = {
  avancou: 'Avançou',
  retrocedeu: 'Retrocedeu',
  concluiu: 'Concluiu',
  encerrou: 'Encerrou',
};
const STATUS_ORDER: readonly MovementStatus[] = ['avancou', 'retrocedeu', 'concluiu', 'encerrou'];

/** Texto escuro dos rótulos de valor (`--color-foreground`). */
const LABEL_COLOR = '#171c1a';
const TICK = { fontSize: 12, fill: AXIS_TEXT_COLOR } as const;
const TOOLTIP_STYLE = { borderRadius: 6, borderColor: GRID_COLOR, fontSize: 13 } as const;
/** Largura máxima do nome da etapa no eixo; o nome inteiro fica na dica e na tabela. */
const MAX_TICK_CHARS = 18;

function truncate(text: unknown): string {
  const value = String(text);
  return value.length > MAX_TICK_CHARS ? `${value.slice(0, MAX_TICK_CHARS - 1)}…` : value;
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${formatCount(count)} ${count === 1 ? singular : pluralForm}`;
}

// ---------------------------------------------------------------------------
// Estrutura comum
// ---------------------------------------------------------------------------

function ChartFigure({
  title,
  description,
  children,
}: {
  title: string;
  description?: string | undefined;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <figure aria-labelledby={titleId} className="relative min-w-0 rounded-lg border bg-card p-4 text-card-foreground">
      <figcaption>
        <h3 id={titleId} className="font-semibold">
          {title}
        </h3>
        {description === undefined ? null : <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </figcaption>
      <div className="mt-3 min-w-0 space-y-4">{children}</div>
    </figure>
  );
}

/** Desenho do gráfico, escondido do leitor de tela (que lê a `DataTable`). */
function ChartArea({ children }: { children: ReactNode }) {
  return (
    <div aria-hidden="true" className="min-w-0">
      {children}
    </div>
  );
}

type TableRow = { key: string; cells: readonly string[] };

/**
 * Os números do gráfico em tabela, só para leitor de tela. A primeira coluna é o cabeçalho da linha.
 * O `sr-only` fica num `<div>`: numa `<table>` o `overflow: hidden` não vale e a largura dela
 * alargaria a página no celular.
 */
function DataTable({ caption, head, rows }: { caption: string; head: readonly string[]; rows: readonly TableRow[] }) {
  return (
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((cell, i) =>
                i === 0 ? (
                  <th key={i} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={i}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NoData({ children }: { children: ReactNode }) {
  return <p className="rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{children}</p>;
}

// ---------------------------------------------------------------------------
// Barras horizontais (nome no eixo vertical, que cabe melhor no celular)
// ---------------------------------------------------------------------------

type BarDatum = { key: string; label: string; value: number; valueText: string; fill: string };

/** Barra com a cor do próprio dado (substitui o `<Cell>`, obsoleto no recharts 3). */
function ColoredBar(props: BarShapeProps) {
  const datum = props.payload as BarDatum | undefined;
  return <Rectangle {...props} fill={datum?.fill ?? CHART_COLORS.slate} />;
}

function HorizontalBars({ data, valueName, decimals = false }: { data: readonly BarDatum[]; valueName: string; decimals?: boolean }) {
  const height = Math.max(96, data.length * 36 + 36);
  return (
    <ChartArea>
      <ResponsiveContainer width="100%" height={height}>
        <BarChart data={[...data]} layout="vertical" margin={{ top: 4, right: 48, bottom: 4, left: 4 }} accessibilityLayer={false}>
          <CartesianGrid horizontal={false} stroke={GRID_COLOR} />
          <XAxis type="number" allowDecimals={decimals} tick={TICK} stroke={GRID_COLOR} />
          <YAxis
            type="category"
            dataKey="label"
            width={132}
            interval={0}
            tick={TICK}
            tickFormatter={truncate}
            stroke={GRID_COLOR}
          />
          <Tooltip
            cursor={{ fill: 'rgba(0, 0, 0, 0.04)' }}
            contentStyle={TOOLTIP_STYLE}
            formatter={(_value, _name, item) => [(item.payload as BarDatum | undefined)?.valueText ?? '', valueName]}
          />
          <Bar dataKey="value" name={valueName} shape={ColoredBar} maxBarSize={28} radius={[0, 4, 4, 0]}>
            <LabelList dataKey="valueText" position="right" fill={LABEL_COLOR} fontSize={12} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </ChartArea>
  );
}

// ---------------------------------------------------------------------------
// Gráficos
// ---------------------------------------------------------------------------

/** Novos visitantes por dia (semana), semana (mês) ou mês (ano e personalizado), Req. 13.10. */
export function NewVisitorsChart({ report }: { report: Report }) {
  const preset: PeriodPreset = report.period.preset;
  const title = `Novos visitantes por ${granularityLabel(preset)}`;
  const points = report.newBySubperiod.map((b) => ({
    key: b.from,
    label: subperiodLabel(b, preset),
    long: subperiodLongLabel(b),
    count: b.count,
  }));
  return (
    <ChartFigure title={title} description={plural(report.newVisitors, 'novo visitante no período', 'novos visitantes no período')}>
      {report.newVisitors === 0 ? (
        <NoData>Nenhum novo visitante no período.</NoData>
      ) : (
        <>
          <ChartArea>
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={points} margin={{ top: 8, right: 16, bottom: 4, left: 0 }} accessibilityLayer={false}>
                <CartesianGrid vertical={false} stroke={GRID_COLOR} />
                <XAxis dataKey="label" tick={TICK} stroke={GRID_COLOR} interval="preserveStartEnd" minTickGap={12} />
                <YAxis allowDecimals={false} width={36} tick={TICK} stroke={GRID_COLOR} />
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  labelFormatter={(_label, payload) => (payload[0]?.payload as { long?: string } | undefined)?.long ?? ''}
                  formatter={(value) => [formatCount(Number(value)), 'Novos visitantes']}
                />
                <Line
                  type="monotone"
                  dataKey="count"
                  name="Novos visitantes"
                  stroke={PRIMARY_CHART_COLOR}
                  strokeWidth={2}
                  dot={{ r: 3, fill: PRIMARY_CHART_COLOR }}
                />
              </LineChart>
            </ResponsiveContainer>
          </ChartArea>
          <DataTable
            caption={title}
            head={[preset === 'week' ? 'Dia' : preset === 'month' ? 'Semana' : 'Mês', 'Novos visitantes']}
            rows={points.map((p) => ({ key: p.key, cells: [p.long, formatCount(p.count)] }))}
          />
        </>
      )}
    </ChartFigure>
  );
}

/** Movimentações do Período por status (Req. 13.9). */
export function MovementsChart({ report }: { report: Report }) {
  const title = 'Movimentações por status';
  const data: BarDatum[] = STATUS_ORDER.map((status) => ({
    key: status,
    label: STATUS_LABELS[status],
    value: report.movementsByStatus[status],
    valueText: formatCount(report.movementsByStatus[status]),
    fill: STATUS_COLORS[status],
  }));
  return (
    <ChartFigure title={title} description={plural(report.movementsTotal, 'movimentação no período', 'movimentações no período')}>
      {report.movementsTotal === 0 ? (
        <NoData>Nenhuma movimentação no período.</NoData>
      ) : (
        <>
          <HorizontalBars data={data} valueName="Movimentações" />
          <DataTable caption={title} head={['Status', 'Movimentações']} rows={data.map((d) => ({ key: d.key, cells: [d.label, d.valueText] }))} />
        </>
      )}
    </ChartFigure>
  );
}

/**
 * Visitantes por etapa agora (Req. 13.8). Com um workflow escolhido, as etapas dele (com zeros);
 * sem workflow, um gráfico por workflow, só os que têm visitantes nos filtros.
 */
export function StagesChart({ groups, singleWorkflow }: { groups: readonly StageGroup[]; singleWorkflow: boolean }) {
  const title = 'Visitantes por etapa (agora)';
  const visible = singleWorkflow ? groups : groups.filter((g) => g.total > 0);
  const description = singleWorkflow
    ? visible[0]?.name
    : 'Todos os workflows. Os que não têm visitantes nos filtros não aparecem.';
  let content: ReactNode;
  if (visible.length === 0) {
    content = <NoData>{singleWorkflow ? 'Este workflow não tem etapas.' : 'Nenhum visitante nas etapas.'}</NoData>;
  } else {
    content = (
      <>
        {visible.map((group) => {
          const data: BarDatum[] = group.stages.map((s) => ({
            key: s.stageId,
            label: s.label,
            value: s.count,
            valueText: formatCount(s.count),
            fill: s.fill,
          }));
          return (
            <div key={group.workflowId} className="min-w-0">
              {singleWorkflow ? null : (
                <h4 className="mb-1 text-sm font-medium">
                  {group.archived ? `${group.name} (arquivado)` : group.name}{' '}
                  <span className="font-normal text-muted-foreground">{`· ${plural(group.total, 'visitante', 'visitantes')}`}</span>
                </h4>
              )}
              <HorizontalBars data={data} valueName="Visitantes" />
            </div>
          );
        })}
        <DataTable
          caption={title}
          head={singleWorkflow ? ['Etapa', 'Visitantes'] : ['Etapa', 'Workflow', 'Visitantes']}
          rows={visible.flatMap((group) =>
            group.stages.map((s) => ({
              key: s.stageId,
              cells: singleWorkflow ? [s.label, formatCount(s.count)] : [s.label, group.name, formatCount(s.count)],
            })),
          )}
        />
      </>
    );
  }
  return (
    <ChartFigure title={title} description={description}>
      {content}
    </ChartFigure>
  );
}

/** Tempo médio na etapa de origem das movimentações do Período (Req. 13.14). */
export function DurationsChart({ durations }: { durations: readonly DurationBar[] }) {
  const title = 'Tempo médio por etapa';
  const data: BarDatum[] = durations.map((d) => ({
    key: d.stageId,
    label: d.label,
    value: d.averageDays,
    valueText: formatDecimal(d.averageDays),
    fill: d.fill,
  }));
  return (
    <ChartFigure title={title} description="Dias na etapa antes de cada movimentação do período">
      {durations.length === 0 ? (
        <NoData>Nenhuma movimentação no período.</NoData>
      ) : (
        <>
          <HorizontalBars data={data} valueName="Dias em média" decimals />
          <DataTable
            caption={title}
            head={['Etapa', 'Média', 'Movimentações']}
            rows={durations.map((d) => ({ key: d.stageId, cells: [d.label, formatDays(d.averageDays), formatCount(d.movements)] }))}
          />
        </>
      )}
    </ChartFigure>
  );
}
