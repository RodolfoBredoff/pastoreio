import { describe, expect, it } from 'vitest';
import { daysInStageLabel, formatPhone } from './format';

describe('formatPhone', () => {
  it.each([
    ['1134567890', '(11) 3456-7890'],
    ['11987654321', '(11) 98765-4321'],
    ['551134567890', '+55 (11) 3456-7890'],
    ['5511987654321', '+55 (11) 98765-4321'],
    ['351912345678', '+351912345678'],
    ['12345', '12345'],
  ])('%s → %s', (digits, text) => {
    expect(formatPhone(digits)).toBe(text);
  });
});

describe('daysInStageLabel', () => {
  it.each([
    [0, 'Entrou hoje'],
    [1, '1 dia na etapa'],
    [12, '12 dias na etapa'],
  ])('%i → %s', (days, text) => {
    expect(daysInStageLabel(days)).toBe(text);
  });
});
