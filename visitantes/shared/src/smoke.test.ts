import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

// Confere que vitest e fast-check funcionam juntos neste workspace.
// No fast-check 5, fc.assert devolve uma Promise e precisa de await.
describe('ambiente de testes do shared', () => {
  it('roda uma propriedade do fast-check com 100 execuções', async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer()), (xs) => {
        expect([...xs].reverse().reverse()).toEqual(xs);
      }),
      { numRuns: 100 },
    );
  });
});
