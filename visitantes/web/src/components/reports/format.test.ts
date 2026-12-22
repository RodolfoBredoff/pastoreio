import { describe, expect, it } from 'vitest';
import {
  cohortDetail,
  formatCount,
  formatDate,
  formatDays,
  formatPercent,
  granularityLabel,
  periodLabel,
  subperiodLabel,
  subperiodLongLabel,
} from './format';

describe('números', () => {
  it('porcentagem com 1 casa em pt-BR e "—" sem base', () => {
    expect(formatPercent((3 * 100) / 7)).toBe('42,9%');
    expect(formatPercent(100)).toBe('100,0%');
    expect(formatPercent(0)).toBe('0,0%');
    expect(formatPercent(null)).toBe('—');
  });

  it('dias com 1 casa, singular só em 1', () => {
    expect(formatDays(2.5)).toBe('2,5 dias');
    expect(formatDays(1)).toBe('1,0 dia');
    expect(formatDays(0)).toBe('0,0 dias');
    expect(formatDays(null)).toBe('—');
  });

  it('contagem com separador de milhar e frase da coorte', () => {
    expect(formatCount(1234)).toBe('1.234');
    expect(cohortDetail(3, 7)).toBe('3 de 7 novos visitantes');
    expect(cohortDetail(1, 1)).toBe('1 de 1 novo visitante');
    expect(cohortDetail(0, 0)).toBe('Nenhum novo visitante no período');
  });
});

describe('datas e períodos', () => {
  it('data de calendário sem fuso', () => {
    expect(formatDate('2025-01-05')).toBe('05/01/2025');
  });

  it('nome do período por tipo', () => {
    expect(periodLabel({ preset: 'week', from: '2025-12-22', to: '2025-12-28' })).toBe('Semana de 22/12/2025 a 28/12/2025');
    expect(periodLabel({ preset: 'month', from: '2025-03-01', to: '2025-03-31' })).toBe('Março de 2025');
    expect(periodLabel({ preset: 'year', from: '2025-01-01', to: '2025-12-31' })).toBe('2025');
    expect(periodLabel({ preset: 'custom', from: '2025-12-01', to: '2025-12-15' })).toBe('01/12/2025 a 15/12/2025');
    expect(periodLabel({ preset: 'custom', from: '2025-12-01', to: '2025-12-01' })).toBe('01/12/2025');
  });

  it('rótulos do eixo: dia na semana, semana no mês, mês no ano e no personalizado', () => {
    expect(granularityLabel('week')).toBe('dia');
    expect(granularityLabel('month')).toBe('semana');
    expect(granularityLabel('year')).toBe('mês');
    expect(granularityLabel('custom')).toBe('mês');
    expect(subperiodLabel({ from: '2025-12-22', to: '2025-12-22' }, 'week')).toBe('seg 22/12');
    expect(subperiodLabel({ from: '2025-12-28', to: '2025-12-28' }, 'week')).toBe('dom 28/12');
    expect(subperiodLabel({ from: '2025-12-01', to: '2025-12-07' }, 'month')).toBe('1–7/12');
    expect(subperiodLabel({ from: '2026-02-01', to: '2026-02-01' }, 'month')).toBe('1/02');
    expect(subperiodLabel({ from: '2025-12-01', to: '2025-12-31' }, 'year')).toBe('dez/25');
    expect(subperiodLabel({ from: '2025-12-15', to: '2025-12-31' }, 'custom')).toBe('dez/25');
    expect(subperiodLongLabel({ from: '2025-12-01', to: '2025-12-07' })).toBe('01/12/2025 a 07/12/2025');
    expect(subperiodLongLabel({ from: '2025-12-22', to: '2025-12-22' })).toBe('22/12/2025');
  });
});
