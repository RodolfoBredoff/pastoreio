// Textos dos relatórios em pt-BR: números, porcentagens, dias e datas 'AAAA-MM-DD'.
//
// As datas do relatório são de calendário (America/Sao_Paulo, já resolvidas pela API e por
// `resolvePeriod`), então são lidas como texto, sem passar por fuso horário.
import type { Period, PeriodPreset, Subperiod } from '@visitantes/shared/reports/periods';

/** O que aparece no lugar de um valor que não existe (por exemplo, taxa sem novos visitantes). */
export const EMPTY_VALUE = '—';

const integer = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const;
const MONTHS_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'] as const;
const WEEKDAYS_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'] as const;

/** Contagem com separador de milhar: `1.234`. */
export function formatCount(value: number): string {
  return integer.format(value);
}

/** Número com 1 casa decimal: `2,5`. */
export function formatDecimal(value: number): string {
  return oneDecimal.format(value);
}

/** Porcentagem 0–100 com 1 casa (`42,9%`), ou "—" quando não há base de cálculo. */
export function formatPercent(percent: number | null): string {
  return percent === null ? EMPTY_VALUE : `${oneDecimal.format(percent)}%`;
}

/** Dias com 1 casa (`2,5 dias`, `1,0 dia`), ou "—". */
export function formatDays(days: number | null): string {
  if (days === null) return EMPTY_VALUE;
  return `${oneDecimal.format(days)} ${days === 1 ? 'dia' : 'dias'}`;
}

/** "3 de 7 novos visitantes" (a base das taxas é a coorte de novos visitantes). */
export function cohortDetail(count: number, cohort: number): string {
  if (cohort === 0) return 'Nenhum novo visitante no período';
  return `${formatCount(count)} de ${formatCount(cohort)} ${cohort === 1 ? 'novo visitante' : 'novos visitantes'}`;
}

type DateParts = { year: number; month: number; day: number };

function partsOf(date: string): DateParts {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return { year, month, day };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function weekdayOf({ year, month, day }: DateParts): number {
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  return d.getUTCDay();
}

/** 'AAAA-MM-DD' → '22/12/2025'. */
export function formatDate(date: string): string {
  const { year, month, day } = partsOf(date);
  return `${pad2(day)}/${pad2(month)}/${String(year).padStart(4, '0')}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Nome do Período:
 * - semana: "Semana de 22/12/2025 a 28/12/2025";
 * - mês: "Dezembro de 2025";
 * - ano: "2025";
 * - personalizado: "01/12/2025 a 15/12/2025" (ou só a data, se for um dia).
 */
export function periodLabel(period: Period): string {
  const from = partsOf(period.from);
  switch (period.preset) {
    case 'week':
      return `Semana de ${formatDate(period.from)} a ${formatDate(period.to)}`;
    case 'month':
      return `${capitalize(MONTHS[from.month - 1] ?? '')} de ${from.year}`;
    case 'year':
      return String(from.year);
    case 'custom':
    default:
      return period.from === period.to ? formatDate(period.from) : `${formatDate(period.from)} a ${formatDate(period.to)}`;
  }
}

/** Granularidade do gráfico de novos visitantes (Req. 13.10): semana → dia, mês → semana, ano e personalizado → mês. */
export function granularityLabel(preset: PeriodPreset): 'dia' | 'semana' | 'mês' {
  if (preset === 'week') return 'dia';
  if (preset === 'month') return 'semana';
  return 'mês';
}

/**
 * Rótulo curto de um subperíodo no eixo do gráfico:
 * - semana (baldes por dia): "seg 22/12";
 * - mês (baldes por semana, sempre dentro do mês): "1–7/12" (ou "1/12" num balde de um dia);
 * - ano e personalizado (baldes por mês): "dez/25".
 */
export function subperiodLabel(bucket: Subperiod, preset: PeriodPreset): string {
  const from = partsOf(bucket.from);
  if (preset === 'week') return `${WEEKDAYS_SHORT[weekdayOf(from)] ?? ''} ${pad2(from.day)}/${pad2(from.month)}`;
  if (preset === 'month') {
    const to = partsOf(bucket.to);
    if (bucket.from === bucket.to) return `${from.day}/${pad2(from.month)}`;
    return to.month === from.month
      ? `${from.day}–${to.day}/${pad2(from.month)}`
      : `${from.day}/${pad2(from.month)}–${to.day}/${pad2(to.month)}`;
  }
  return `${MONTHS_SHORT[from.month - 1] ?? ''}/${String(from.year % 100).padStart(2, '0')}`;
}

/** Rótulo completo de um subperíodo (tabela e dica do gráfico): "22/12/2025" ou "01/12/2025 a 07/12/2025". */
export function subperiodLongLabel(bucket: Subperiod): string {
  return bucket.from === bucket.to ? formatDate(bucket.from) : `${formatDate(bucket.from)} a ${formatDate(bucket.to)}`;
}
