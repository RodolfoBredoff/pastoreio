// Conversões do formulário de etapa (Req. 5.5, 5.7, 5.8).
import { validateOrder } from '@visitantes/shared/movement';
import { MESSAGES } from '@visitantes/shared/validation';
import { describe, expect, it } from 'vitest';
import {
  createStageBody,
  describeExpectedDays,
  draftOf,
  expectedDaysValue,
  moveInOrder,
  swatchClass,
  updateStageBody,
} from './stage-options';
import type { StageJson } from './types';

const STAGE: StageJson = { id: 's1', name: 'Contato feito', position: 1, color: 'yellow', expected_days: 7, kind: 'open' };

describe('expectedDaysValue', () => {
  it('vazio é sem prazo; aceita vírgula decimal sem arredondar', () => {
    expect(expectedDaysValue('')).toBeNull();
    expect(expectedDaysValue('   ')).toBeNull();
    expect(expectedDaysValue(' 7 ')).toBe(7);
    expect(expectedDaysValue('1,5')).toBe(1.5);
    expect(expectedDaysValue('abc')).toBeNaN();
  });
});

describe('createStageBody', () => {
  it.each(['0', '366', '1.5', '1,5', 'abc'])('recusa o prazo %s com a mensagem da API', (days) => {
    const result = createStageBody({ name: 'Batismo', color: 'blue', days, kind: 'open' });
    expect(result).toEqual({ ok: false, message: MESSAGES.expectedDays, field: 'expected_days' });
  });

  it.each([
    ['1', 1],
    ['365', 365],
    ['', null],
  ])('aceita o prazo "%s"', (days, expected) => {
    const result = createStageBody({ name: '  Batismo  ', color: 'blue', days, kind: 'done' });
    expect(result).toEqual({ ok: true, data: { name: 'Batismo', color: 'blue', expected_days: expected, kind: 'done' } });
  });
});

describe('updateStageBody', () => {
  it('null quando nada mudou (espaços a mais no nome não contam)', () => {
    expect(updateStageBody(STAGE, draftOf(STAGE))).toBeNull();
    expect(updateStageBody(STAGE, { ...draftOf(STAGE), name: ' Contato   feito ' })).toBeNull();
  });

  it('só os campos alterados, já validados', () => {
    expect(updateStageBody(STAGE, { ...draftOf(STAGE), days: '', kind: 'dropped' })).toEqual({
      ok: true,
      data: { expected_days: null, kind: 'dropped' },
    });
  });

  it('nome vazio é recusado', () => {
    expect(updateStageBody(STAGE, { ...draftOf(STAGE), name: '  ' })).toEqual({
      ok: false,
      message: 'Informe o nome da etapa',
      field: 'name',
    });
  });
});

describe('moveInOrder', () => {
  const ids = ['a', 'b', 'c'];

  it('troca com o vizinho e devolve uma permutação exata', () => {
    expect(moveInOrder(ids, 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveInOrder(ids, 1, 1)).toEqual(['a', 'c', 'b']);
    const moved = moveInOrder(ids, 2, -1);
    expect(validateOrder(ids, moved)).toEqual(moved);
  });

  it('null fora dos limites', () => {
    expect(moveInOrder(ids, 0, -1)).toBeNull();
    expect(moveInOrder(ids, 2, 1)).toBeNull();
    expect(moveInOrder(ids, 5, -1)).toBeNull();
  });
});

describe('rótulos', () => {
  it('prazo e cor desconhecida', () => {
    expect(describeExpectedDays(null)).toBe('Sem prazo');
    expect(describeExpectedDays(1)).toBe('1 dia');
    expect(describeExpectedDays(14)).toBe('14 dias');
    expect(swatchClass('teal')).toBe(swatchClass('slate'));
  });
});
