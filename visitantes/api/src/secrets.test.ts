import { describe, expect, it } from 'vitest';
import { createSecretStore, secretParamNames, SECRETS_RETRY_MS, SECRETS_TTL_MS, type Secrets } from './secrets';

const v = (n: number): Secrets => ({ originVerify: `ov-${n}`, sessionPepper: `pp-${n}` });

function setup(results: (Secrets | Error)[]) {
  let t = 1_000_000;
  let calls = 0;
  const stale: unknown[] = [];
  const store = createSecretStore({
    now: () => t,
    load: async () => {
      const r = results[Math.min(calls, results.length - 1)] as Secrets | Error;
      calls++;
      if (r instanceof Error) throw r;
      return r;
    },
    onStaleError: (e) => stale.push(e),
  });
  return {
    store,
    advance: (ms: number) => {
      t += ms;
    },
    calls: () => calls,
    stale,
  };
}

describe('createSecretStore', () => {
  it('lê uma vez, guarda por 5 min e renova depois', async () => {
    const s = setup([v(1), v(2)]);
    expect(await s.store.get()).toEqual(v(1));
    s.advance(SECRETS_TTL_MS - 1);
    expect(await s.store.get()).toEqual(v(1));
    expect(s.calls()).toBe(1);
    s.advance(1);
    expect(await s.store.get()).toEqual(v(2));
    expect(s.calls()).toBe(2);
  });

  it('chamadas simultâneas dividem a mesma leitura', async () => {
    const s = setup([v(1)]);
    const all = await Promise.all([s.store.get(), s.store.get(), s.store.get()]);
    expect(all).toEqual([v(1), v(1), v(1)]);
    expect(s.calls()).toBe(1);
  });

  it('sem valor anterior, a falha sobe; com valor anterior, segue com ele e tenta de novo em 30 s', async () => {
    const boom = new Error('ThrottlingException');
    const s = setup([boom, v(1), boom, v(2)]);
    await expect(s.store.get()).rejects.toBe(boom);
    expect(await s.store.get()).toEqual(v(1));
    s.advance(SECRETS_TTL_MS);
    expect(await s.store.get()).toEqual(v(1));
    expect(s.stale).toEqual([boom]);
    s.advance(SECRETS_RETRY_MS - 1);
    expect(await s.store.get()).toEqual(v(1));
    expect(s.calls()).toBe(3);
    s.advance(1);
    expect(await s.store.get()).toEqual(v(2));
  });

  it('set fixa os valores sem chamar load; set(null) volta a ler', async () => {
    const s = setup([v(1), v(2)]);
    s.store.set(v(9));
    expect(await s.store.get()).toEqual(v(9));
    expect(s.calls()).toBe(0);
    s.store.set(null);
    expect(await s.store.get()).toEqual(v(1));
  });
});

describe('secretParamNames', () => {
  it('lê os nomes das variáveis da Lambda e recusa ausência', () => {
    expect(
      secretParamNames({ ORIGIN_VERIFY_SECRET_PARAM: '/visitantes/origin-verify-secret', SESSION_PEPPER_PARAM: '/visitantes/session-pepper' }),
    ).toEqual({ originVerify: '/visitantes/origin-verify-secret', sessionPepper: '/visitantes/session-pepper' });
    expect(() => secretParamNames({ ORIGIN_VERIFY_SECRET_PARAM: '/a' })).toThrow(/SESSION_PEPPER_PARAM/);
  });
});
