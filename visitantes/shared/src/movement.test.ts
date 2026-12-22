import { describe, expect, it } from 'vitest';
import { movementStatus, validateOrder } from './movement';

describe('movementStatus', () => {
  it('usa a posição quando o destino está em andamento', () => {
    expect(movementStatus({ position: 0 }, { position: 2, kind: 'open' })).toBe('avancou');
    expect(movementStatus({ position: 3 }, { position: 1, kind: 'open' })).toBe('retrocedeu');
  });

  it('dá precedência ao tipo do destino sobre a posição', () => {
    expect(movementStatus({ position: 4 }, { position: 1, kind: 'done' })).toBe('concluiu');
    expect(movementStatus({ position: 0 }, { position: 3, kind: 'dropped' })).toBe('encerrou');
  });
});

describe('validateOrder', () => {
  const ids = ['a', 'b', 'c'];

  it('aceita uma permutação exata e devolve a nova ordem', () => {
    expect(validateOrder(ids, ['c', 'a', 'b'])).toEqual(['c', 'a', 'b']);
    expect(validateOrder([], [])).toEqual([]);
  });

  it('recusa id faltando, repetido, desconhecido ou a mais', () => {
    expect(validateOrder(ids, ['a', 'b'])).toBeNull();
    expect(validateOrder(ids, ['a', 'a', 'b'])).toBeNull();
    expect(validateOrder(ids, ['a', 'b', 'x'])).toBeNull();
    expect(validateOrder(ids, ['a', 'b', 'c', 'd'])).toBeNull();
  });

  it('recusa o que não é array de strings', () => {
    expect(validateOrder(ids, 'a,b,c')).toBeNull();
    expect(validateOrder(ids, null)).toBeNull();
    expect(validateOrder(ids, { 0: 'a', 1: 'b', 2: 'c', length: 3 })).toBeNull();
    expect(validateOrder(['1', '2'], [1, 2])).toBeNull();
    expect(validateOrder(ids, ['a', , 'c'])).toBeNull();
  });

  it('não devolve a mesma referência recebida', () => {
    const proposed = ['b', 'c', 'a'];
    const result = validateOrder(ids, proposed);
    expect(result).toEqual(proposed);
    expect(result).not.toBe(proposed);
  });
});
