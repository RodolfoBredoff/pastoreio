import { describe, expect, it } from 'vitest';
import { daysInStage, isOverdue } from './overdue';

const DAY = 24 * 60 * 60 * 1000;
const entered = new Date('2026-12-01T12:00:00.000Z');
const after = (ms: number) => new Date(entered.getTime() + ms);

describe('daysInStage', () => {
  it('conta só dias completos e nunca fica negativo', () => {
    expect(daysInStage(entered, after(DAY - 1))).toBe(0);
    expect(daysInStage(entered, after(DAY))).toBe(1);
    expect(daysInStage(entered, after(-5 * DAY))).toBe(0);
    expect(daysInStage(new Date('invalida'), entered)).toBe(0);
  });
});

describe('isOverdue', () => {
  const open3 = { kind: 'open', expectedDays: 3 } as const;

  it('fica atrasado só depois de passar o prazo', () => {
    expect(isOverdue(open3, entered, after(3 * DAY))).toBe(false);
    expect(isOverdue(open3, entered, after(4 * DAY - 1))).toBe(false);
    expect(isOverdue(open3, entered, after(4 * DAY))).toBe(true);
  });

  it('ignora etapa sem prazo ou que não está em andamento', () => {
    const late = after(100 * DAY);
    expect(isOverdue({ kind: 'open', expectedDays: null }, entered, late)).toBe(false);
    expect(isOverdue({ kind: 'done', expectedDays: 3 }, entered, late)).toBe(false);
    expect(isOverdue({ kind: 'dropped', expectedDays: 3 }, entered, late)).toBe(false);
  });
});
