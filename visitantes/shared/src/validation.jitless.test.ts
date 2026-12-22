// O zod roda sem JIT (validation.ts chama `z.config({ jitless: true })`): sem `new Function`, que a CSP
// do portal bloqueia e registra como violação no console. Arquivo separado para que os esquemas de
// validation.ts sejam usados pela primeira vez aqui dentro (o JIT compila no primeiro parse).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseInput, visitorCreateSchema } from './validation';

describe('zod sem JIT', () => {
  it('a configuração global fica com jitless', () => {
    expect(z.config().jitless).toBe(true);
  });

  it('montar e usar esquemas não chama Function', () => {
    const original = globalThis.Function;
    let calls = 0;
    globalThis.Function = new Proxy(original, {
      apply(target, thisArg, args: unknown[]) {
        calls += 1;
        return Reflect.apply(target, thisArg, args);
      },
      construct(target, args: unknown[]) {
        calls += 1;
        return Reflect.construct(target, args);
      },
    });
    try {
      expect(parseInput(visitorCreateSchema, { full_name: 'Ana Souza', phone: '(11) 98765-4321' }).ok).toBe(true);
      expect(parseInput(visitorCreateSchema, {}).ok).toBe(false);
      const fresh = z.object({ name: z.string(), tags: z.array(z.string()) });
      expect(fresh.parse({ name: 'x', tags: ['a'] })).toEqual({ name: 'x', tags: ['a'] });
    } finally {
      globalThis.Function = original;
    }
    expect(calls).toBe(0);
  });
});
