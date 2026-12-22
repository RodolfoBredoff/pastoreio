// Períodos dos relatórios (design: "Relatórios (`computeReport`)", Req. 13.4 e 13.10).
//
// Datas de calendário 'AAAA-MM-DD' de America/Sao_Paulo. O Período é [from, to], com as
// duas datas incluídas. Funções puras: nada aqui lê o relógio.
//
// As contas de calendário usam "números de dia" (dias desde 1970-01-01) calculados em UTC,
// onde todo dia tem 24 h. O fuso só entra em `startOfDayInSaoPaulo` e `periodBounds`, que
// convertem datas de São Paulo em instantes com `Intl`.
import { SAO_PAULO_TZ, todayInSaoPaulo } from '../dates';

export type PeriodPreset = 'week' | 'month' | 'year' | 'custom';

export const PERIOD_PRESETS: readonly PeriodPreset[] = ['week', 'month', 'year', 'custom'];

/** Período do relatório: datas 'AAAA-MM-DD' com `from <= to`, as duas incluídas. */
export type Period = { preset: PeriodPreset; from: string; to: string };

/** Subperíodo (balde) do gráfico de novos visitantes, com as duas datas incluídas. */
export type Subperiod = { from: string; to: string };

/** Anos aceitos nas datas de entrada de `resolvePeriod` (os mesmos da data da primeira visita). */
export const PERIOD_MIN_YEAR = 1900;
export const PERIOD_MAX_YEAR = 2100;

const MESSAGES = {
  preset: 'Tipo de período inválido',
  ref: 'Data de referência do período inválida',
  from: 'Data inicial do período inválida',
  to: 'Data final do período inválida',
  order: 'A data inicial do período deve ser anterior ou igual à data final',
  period: 'Período inválido',
  date: 'Data inválida',
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Meia-noite UTC em ms. `setUTCFullYear` não troca os anos 0–99 por 19xx, como `Date.UTC`. */
function utcMs(year: number, month: number, day: number): number {
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  return d.getTime();
}

/** Número do dia de uma data 'AAAA-MM-DD' que existe no calendário, ou `null`. */
function toDayNumber(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = DATE_RE.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const ms = utcMs(year, month, day);
  // Dia que não existe (31/04, 29/02 fora de ano bissexto) "transborda" para o mês seguinte.
  if (new Date(ms).getUTCDate() !== day) return null;
  return ms / DAY_MS;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDay(dayNum: number): string {
  const d = new Date(dayNum * DAY_MS);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** Dia da semana ISO: 1 = segunda … 7 = domingo. 1970-01-01 foi uma quinta-feira. */
function isoWeekday(dayNum: number): number {
  return ((((dayNum + 3) % 7) + 7) % 7) + 1;
}

function monthStart(dayNum: number): number {
  return dayNum - (new Date(dayNum * DAY_MS).getUTCDate() - 1);
}

function monthEnd(dayNum: number): number {
  const d = new Date(dayNum * DAY_MS);
  // Dia 0 do mês seguinte é o último dia deste mês.
  return utcMs(d.getUTCFullYear(), d.getUTCMonth() + 2, 0) / DAY_MS;
}

/** `true` se `value` é uma data 'AAAA-MM-DD' que existe no calendário. */
export function isCalendarDate(value: unknown): value is string {
  return toDayNumber(value) !== null;
}

/** Soma `days` dias a uma data 'AAAA-MM-DD'. Lança `RangeError` se a data for inválida. */
export function addDays(date: string, days: number): string {
  const dayNum = toDayNumber(date);
  if (dayNum === null || !Number.isInteger(days)) throw new RangeError(MESSAGES.date);
  return formatDay(dayNum + days);
}

/** Data de entrada do `resolvePeriod`: precisa existir e estar entre 1900 e 2100. */
function inputDay(value: string | undefined, message: string): number {
  const dayNum = toDayNumber(value);
  if (dayNum === null) throw new RangeError(message);
  const year = Number((value as string).slice(0, 4));
  if (year < PERIOD_MIN_YEAR || year > PERIOD_MAX_YEAR) throw new RangeError(message);
  return dayNum;
}

/**
 * Período de um preset (Req. 13.4), a partir da data de referência `ref` ('AAAA-MM-DD',
 * normalmente `todayInSaoPaulo(now)`):
 * - `week`: a semana ISO que contém `ref`, de segunda a domingo (pode cruzar a virada do ano);
 * - `month`: do dia 1 ao último dia do mês de `ref`;
 * - `year`: de 1º de janeiro a 31 de dezembro do ano de `ref`;
 * - `custom`: exatamente `[from, to]`; `ref` é ignorada.
 *
 * `from` e `to` são ignorados nos presets que não são `custom`. Lança `RangeError` com
 * mensagem em pt-BR se o preset for desconhecido, se uma data necessária faltar, não existir
 * no calendário ou tiver ano fora de 1900–2100, ou se `from > to`.
 */
export function resolvePeriod(preset: PeriodPreset, ref: string, from?: string, to?: string): Period {
  switch (preset) {
    case 'week': {
      const day = inputDay(ref, MESSAGES.ref);
      const monday = day - (isoWeekday(day) - 1);
      return { preset, from: formatDay(monday), to: formatDay(monday + 6) };
    }
    case 'month': {
      const day = inputDay(ref, MESSAGES.ref);
      return { preset, from: formatDay(monthStart(day)), to: formatDay(monthEnd(day)) };
    }
    case 'year': {
      inputDay(ref, MESSAGES.ref);
      const year = ref.slice(0, 4);
      return { preset, from: `${year}-01-01`, to: `${year}-12-31` };
    }
    case 'custom': {
      const start = inputDay(from, MESSAGES.from);
      const end = inputDay(to, MESSAGES.to);
      if (start > end) throw new RangeError(MESSAGES.order);
      return { preset, from: formatDay(start), to: formatDay(end) };
    }
    default: {
      // Valor vindo de fora (query string) que escapou da validação.
      const unknown: never = preset;
      throw new RangeError(`${MESSAGES.preset}: ${String(unknown)}`);
    }
  }
}

/** Números do primeiro e do último dia de um Período. Lança `RangeError` se ele for inválido. */
function periodDays(period: Period): { first: number; last: number } {
  if (!PERIOD_PRESETS.includes(period.preset)) throw new RangeError(MESSAGES.period);
  const first = toDayNumber(period.from);
  const last = toDayNumber(period.to);
  if (first === null || last === null || first > last) throw new RangeError(MESSAGES.period);
  return { first, last };
}

/**
 * Baldes do gráfico de novos visitantes por subperíodo (Req. 13.10), em ordem, sem lacuna
 * nem sobreposição, cobrindo o Período inteiro (inclusive os baldes que ficarão com zero):
 * - `week` → um balde por dia;
 * - `month` → um balde por semana ISO (segunda a domingo), cortado nas bordas do Período;
 * - `year` e `custom` → um balde por mês, cortado nas bordas do Período.
 *
 * Lança `RangeError` se o Período for inválido.
 */
export function subperiods(period: Period): Subperiod[] {
  const { first, last } = periodDays(period);
  const buckets: Subperiod[] = [];
  let start = first;
  while (start <= last) {
    let end: number;
    if (period.preset === 'week') end = start;
    else if (period.preset === 'month') end = start + (7 - isoWeekday(start));
    else end = monthEnd(start);
    end = Math.min(end, last);
    buckets.push({ from: formatDay(start), to: formatDay(end) });
    start = end + 1;
  }
  return buckets;
}

const saoPauloClock = new Intl.DateTimeFormat('en-US', {
  timeZone: SAO_PAULO_TZ,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Relógio de São Paulo menos UTC, em ms, no instante `ms` (por exemplo, -3 h). */
function saoPauloOffset(ms: number): number {
  const whole = Math.floor(ms / 1000) * 1000;
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of saoPauloClock.formatToParts(whole)) {
    const value = Number(part.value);
    if (part.type === 'year') year = value;
    else if (part.type === 'month') month = value;
    else if (part.type === 'day') day = value;
    else if (part.type === 'hour') hour = value;
    else if (part.type === 'minute') minute = value;
    else if (part.type === 'second') second = value;
  }
  return utcMs(year, month, day) + ((hour * 60 + minute) * 60 + second) * 1000 - whole;
}

/**
 * Primeiro instante (epoch ms) da data 'AAAA-MM-DD' em America/Sao_Paulo, normalmente 00:00
 * local. Nos dias em que o antigo horário de verão começava à meia-noite, 00:00 não existiu e
 * o dia começou às 01:00; a função devolve esse instante. Lança `RangeError` se a data for
 * inválida.
 */
export function startOfDayInSaoPaulo(date: string): number {
  const dayNum = toDayNumber(date);
  if (dayNum === null) throw new RangeError(MESSAGES.date);
  const wallMidnight = dayNum * DAY_MS;
  // Instante cujo relógio local marca 00:00, usando o deslocamento em volta da meia-noite.
  // Na troca de deslocamento à meia-noite, um dos candidatos cai no dia anterior e o outro é
  // o primeiro instante do dia; ficamos com o menor que cai na data pedida.
  const first = wallMidnight - saoPauloOffset(wallMidnight);
  const second = wallMidnight - saoPauloOffset(first);
  let best: number | null = null;
  for (const candidate of [first, second]) {
    if (todayInSaoPaulo(new Date(candidate)) !== date) continue;
    if (best === null || candidate < best) best = candidate;
  }
  return best ?? first;
}

/**
 * Instantes do Período em America/Sao_Paulo, como intervalo semiaberto `[start, end)` em
 * epoch ms: de 00:00 de `from` até 00:00 do dia seguinte a `to`. Um instante `t` está no
 * Período se e somente se `start <= t < end`, isto é, se a data de `t` em São Paulo está
 * entre `from` e `to`. Lança `RangeError` se o Período for inválido.
 */
export function periodBounds(period: Period): { start: number; end: number } {
  const { last } = periodDays(period);
  return { start: startOfDayInSaoPaulo(period.from), end: startOfDayInSaoPaulo(formatDay(last + 1)) };
}
