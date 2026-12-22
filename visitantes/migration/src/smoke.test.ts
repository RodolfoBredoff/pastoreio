import { describe, expect, it } from 'vitest';

// Confere que o vitest roda neste workspace com a lib ES2023 do tsconfig base.
describe('ambiente de testes da migração', () => {
  it('executa um teste simples', () => {
    expect([3, 1, 2].toSorted()).toEqual([1, 2, 3]);
  });
});
