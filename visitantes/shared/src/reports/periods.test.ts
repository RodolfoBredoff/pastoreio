import { describe, expect, it } from 'vitest';
import { todayInSaoPaulo } from '../dates';
import {
  addDays,
  isCalendarDate,
  periodBounds,
  resolvePeriod,
  startOfDayInSaoPaulo,
  subperiods,
  type Period,
  type PeriodPreset,
} from './periods';

const at = (iso: string) => Date.parse(iso);

describe('resolvePeriod', () => {
  it('semana ISO de segunda a domingo que contém a referência', () => {
    expect(resolvePeriod('week', '2026-12-23')).toEqual({ preset: 'week', from: '2026-12-21', to: '2026-12-27' });
    expect(resolvePeriod('week', '2026-12-21')).toEqual({ preset: 'week', from: '2026-12-21', to: '2026-12-27' });
    expect(resolvePeriod('week', '2026-12-27')).toEqual({ preset: 'week', from: '2026-12-21', to: '2026-12-27' });
  });

  it('semana ISO que cruza a virada do ano', () => {
    expect(resolvePeriod('week', '2027-01-01')).toEqual({ preset: 'week', from: '2026-12-28', to: '2027-01-03' });
    expect(resolvePeriod('week', '2026-01-01')).toEqual({ preset: 'week', from: '2025-12-29', to: '2026-01-04' });
    expect(resolvePeriod('week', '2028-12-31')).toEqual({ preset: 'week', from: '2028-12-25', to: '2028-12-31' });
  });

  it('mês do dia 1 ao último dia, com fevereiro de ano bissexto', () => {
    expect(resolvePeriod('month', '2026-02-15')).toEqual({ preset: 'month', from: '2026-02-01', to: '2026-02-28' });
    expect(resolvePeriod('month', '2028-02-10')).toEqual({ preset: 'month', from: '2028-02-01', to: '2028-02-29' });
    expect(resolvePeriod('month', '2000-02-29').to).toBe('2000-02-29');
    expect(resolvePeriod('month', '2100-02-01').to).toBe('2100-02-28');
    expect(resolvePeriod('month', '2026-12-31')).toEqual({ preset: 'month', from: '2026-12-01', to: '2026-12-31' });
    expect(resolvePeriod('month', '2026-04-30').to).toBe('2026-04-30');
  });

  it('ano de 1º de janeiro a 31 de dezembro', () => {
    expect(resolvePeriod('year', '2026-07-04')).toEqual({ preset: 'year', from: '2026-01-01', to: '2026-12-31' });
  });

  it('personalizado devolve as datas pedidas e ignora a referência', () => {
    expect(resolvePeriod('custom', 'lixo', '2026-01-15', '2026-03-10')).toEqual({
      preset: 'custom',
      from: '2026-01-15',
      to: '2026-03-10',
    });
    expect(resolvePeriod('custom', '', '2026-05-05', '2026-05-05')).toEqual({
      preset: 'custom',
      from: '2026-05-05',
      to: '2026-05-05',
    });
  });

  it('presets fixos ignoram from e to', () => {
    expect(resolvePeriod('year', '2026-07-04', '2020-01-01', 'lixo')).toEqual(resolvePeriod('year', '2026-07-04'));
  });

  it('recusa período personalizado inválido', () => {
    expect(() => resolvePeriod('custom', '2026-01-01')).toThrow('Data inicial do período inválida');
    expect(() => resolvePeriod('custom', '2026-01-01', '2026-01-01')).toThrow('Data final do período inválida');
    expect(() => resolvePeriod('custom', '', '2026-03-10', '2026-03-09')).toThrow(
      'A data inicial do período deve ser anterior ou igual à data final',
    );
    expect(() => resolvePeriod('custom', '', '2026-02-29', '2026-03-01')).toThrow(RangeError);
    expect(() => resolvePeriod('custom', '', '2026-1-5', '2026-03-01')).toThrow(RangeError);
    expect(() => resolvePeriod('custom', '', '1899-12-31', '2026-03-01')).toThrow(RangeError);
    expect(() => resolvePeriod('custom', '', '2026-01-01', '2101-01-01')).toThrow(RangeError);
    expect(() => resolvePeriod('custom', '', '2026-01-01T00:00', '2026-03-01')).toThrow(RangeError);
  });

  it('recusa referência inválida e preset desconhecido', () => {
    expect(() => resolvePeriod('week', '2026-13-01')).toThrow('Data de referência do período inválida');
    expect(() => resolvePeriod('month', '')).toThrow(RangeError);
    expect(() => resolvePeriod('year', '2026-04-31')).toThrow(RangeError);
    expect(() => resolvePeriod('day' as PeriodPreset, '2026-01-01')).toThrow('Tipo de período inválido');
  });
});

describe('subperiods', () => {
  const expectContiguous = (period: Period) => {
    const buckets = subperiods(period);
    expect(buckets[0]?.from).toBe(period.from);
    expect(buckets.at(-1)?.to).toBe(period.to);
    buckets.forEach((b, i) => {
      expect(b.from <= b.to).toBe(true);
      const next = buckets[i + 1];
      if (next !== undefined) expect(next.from).toBe(addDays(b.to, 1));
    });
    return buckets;
  };

  it('semana → um balde por dia', () => {
    const buckets = expectContiguous(resolvePeriod('week', '2027-01-01'));
    expect(buckets.map((b) => b.from)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
    expect(buckets.every((b) => b.from === b.to)).toBe(true);
  });

  it('mês → semanas ISO cortadas nas bordas do mês', () => {
    // 01/12/2026 é terça-feira e 31/12/2026 é quinta-feira.
    expect(expectContiguous(resolvePeriod('month', '2026-12-10'))).toEqual([
      { from: '2026-12-01', to: '2026-12-06' },
      { from: '2026-12-07', to: '2026-12-13' },
      { from: '2026-12-14', to: '2026-12-20' },
      { from: '2026-12-21', to: '2026-12-27' },
      { from: '2026-12-28', to: '2026-12-31' },
    ]);
    // Fevereiro de 2027 começa numa segunda e tem 28 dias: quatro semanas inteiras.
    expect(expectContiguous(resolvePeriod('month', '2027-02-10'))).toEqual([
      { from: '2027-02-01', to: '2027-02-07' },
      { from: '2027-02-08', to: '2027-02-14' },
      { from: '2027-02-15', to: '2027-02-21' },
      { from: '2027-02-22', to: '2027-02-28' },
    ]);
    // Mês que começa num domingo: o primeiro balde tem um dia só.
    expect(subperiods(resolvePeriod('month', '2026-03-01'))[0]).toEqual({ from: '2026-03-01', to: '2026-03-01' });
  });

  it('ano → um balde por mês, com fevereiro bissexto', () => {
    const buckets = expectContiguous(resolvePeriod('year', '2028-06-01'));
    expect(buckets).toHaveLength(12);
    expect(buckets[1]).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(buckets[11]).toEqual({ from: '2028-12-01', to: '2028-12-31' });
  });

  it('personalizado → meses cortados nas bordas do Período', () => {
    expect(expectContiguous(resolvePeriod('custom', '', '2026-01-15', '2026-03-10'))).toEqual([
      { from: '2026-01-15', to: '2026-01-31' },
      { from: '2026-02-01', to: '2026-02-28' },
      { from: '2026-03-01', to: '2026-03-10' },
    ]);
    expect(subperiods(resolvePeriod('custom', '', '2026-05-05', '2026-05-05'))).toEqual([
      { from: '2026-05-05', to: '2026-05-05' },
    ]);
    expect(expectContiguous(resolvePeriod('custom', '', '2025-11-20', '2027-02-02'))).toHaveLength(16);
  });

  it('recusa Período inválido', () => {
    expect(() => subperiods({ preset: 'custom', from: '2026-03-02', to: '2026-03-01' })).toThrow(RangeError);
    expect(() => subperiods({ preset: 'custom', from: '2026-02-30', to: '2026-03-01' })).toThrow(RangeError);
    expect(() => subperiods({ preset: 'x' as PeriodPreset, from: '2026-03-01', to: '2026-03-01' })).toThrow(
      RangeError,
    );
  });
});

describe('startOfDayInSaoPaulo', () => {
  it('é 00:00 em -03:00 nas datas atuais', () => {
    expect(startOfDayInSaoPaulo('2026-12-22')).toBe(at('2026-12-22T03:00:00Z'));
    expect(startOfDayInSaoPaulo('2027-01-01')).toBe(at('2027-01-01T03:00:00Z'));
  });

  it('segue o antigo horário de verão e o horário local de 1914', () => {
    // Início do horário de verão em 04/11/2018: 00:00 não existiu, o dia começou à 01:00 (-02).
    expect(startOfDayInSaoPaulo('2018-11-04')).toBe(at('2018-11-04T03:00:00Z'));
    expect(startOfDayInSaoPaulo('2018-11-05')).toBe(at('2018-11-05T02:00:00Z'));
    // Fim em 17/02/2019: 00:00 (-02) virou 23:00 do dia 16; o dia 17 começou às 00:00 (-03).
    expect(startOfDayInSaoPaulo('2019-02-16')).toBe(at('2019-02-16T02:00:00Z'));
    expect(startOfDayInSaoPaulo('2019-02-17')).toBe(at('2019-02-17T03:00:00Z'));
    // Até 1914 o fuso era -03:06:28; a troca à meia-noite pulou os primeiros 6 min 28 s.
    expect(startOfDayInSaoPaulo('1900-01-01')).toBe(at('1900-01-01T03:06:28Z'));
    expect(startOfDayInSaoPaulo('1914-01-01')).toBe(at('1914-01-01T03:06:28Z'));
  });

  it('é o primeiro instante da data em São Paulo', () => {
    const dates = ['1913-12-31', '1914-01-02', '1985-11-02', '2000-02-29', '2017-10-15', '2018-02-18', '2100-12-31'];
    for (const date of dates) {
      const start = startOfDayInSaoPaulo(date);
      expect(todayInSaoPaulo(new Date(start))).toBe(date);
      expect(todayInSaoPaulo(new Date(start - 1))).toBe(addDays(date, -1));
    }
  });

  it('recusa data inválida', () => {
    expect(() => startOfDayInSaoPaulo('2026-02-29')).toThrow(RangeError);
  });
});

describe('periodBounds', () => {
  it('vai de 00:00 de from até 00:00 do dia seguinte a to, em São Paulo', () => {
    const { start, end } = periodBounds(resolvePeriod('month', '2026-12-10'));
    expect(start).toBe(at('2026-12-01T03:00:00Z'));
    expect(end).toBe(at('2027-01-01T03:00:00Z'));
    expect(todayInSaoPaulo(new Date(start))).toBe('2026-12-01');
    expect(todayInSaoPaulo(new Date(end - 1))).toBe('2026-12-31');
    expect(todayInSaoPaulo(new Date(end))).toBe('2027-01-01');
  });

  it('recusa Período invertido', () => {
    expect(() => periodBounds({ preset: 'week', from: '2026-12-27', to: '2026-12-21' })).toThrow(RangeError);
  });
});

describe('isCalendarDate e addDays', () => {
  it('aceita só datas que existem', () => {
    expect(isCalendarDate('2028-02-29')).toBe(true);
    expect(isCalendarDate('2026-02-29')).toBe(false);
    expect(isCalendarDate('2026-00-10')).toBe(false);
    expect(isCalendarDate(' 2026-01-10')).toBe(false);
    expect(isCalendarDate(20260110)).toBe(false);
  });

  it('soma dias atravessando mês e ano', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(() => addDays('2026-13-01', 1)).toThrow(RangeError);
  });
});
