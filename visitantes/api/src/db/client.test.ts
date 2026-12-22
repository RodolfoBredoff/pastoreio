import { EventEmitter } from 'node:events';
import type pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppPool, getDb, POOL, setDb, type AppPool, type Db } from './client';
import type { DsqlTarget } from './dsql';

const target: DsqlTarget = { endpoint: 'abcdefghijklmnopqrstuvwxyz.dsql.us-east-1.on.aws', region: 'us-east-1' };

/**
 * Faz o papel de `pg.Client` para o pg-pool de verdade, sem rede. Implementa só o que o pg-pool usa:
 * connect(cb) chamando a senha como o pg faz, query, end(cb) e as flags `_queryable`/`_ending`.
 */
class FakeClient extends EventEmitter {
  static created: FakeClient[] = [];
  readonly config: pg.ClientConfig;
  password: string | undefined;
  queries: string[] = [];
  ended = false;
  _queryable = true;
  _ending = false;

  constructor(config: pg.ClientConfig) {
    super();
    this.config = config;
    FakeClient.created.push(this);
  }

  connect(callback: (error?: Error) => void): void {
    const { password } = this.config;
    Promise.resolve(typeof password === 'function' ? password() : password).then(
      (value) => {
        this.password = value;
        callback();
      },
      (error: Error) => callback(error),
    );
  }

  async query(text: string): Promise<{ rows: unknown[]; rowCount: number }> {
    this.queries.push(text);
    return { rows: [{ ok: 1 }], rowCount: 1 };
  }

  end(callback?: () => void): Promise<void> {
    this.ended = true;
    this._ending = true;
    this._queryable = false;
    callback?.();
    return Promise.resolve();
  }
}

let pools: AppPool[] = [];

function makePool(clock: { now: number }, onError = vi.fn<(error: Error) => void>()) {
  let signed = 0;
  const pool = createAppPool(target, {
    Client: FakeClient as unknown as pg.PoolConfig['Client'],
    password: async () => `token-${++signed}`,
    now: () => clock.now,
    onError,
  });
  pools.push(pool);
  return { pool, onError, signed: () => signed };
}

afterEach(async () => {
  await Promise.all(pools.map((p) => p.end()));
  pools = [];
  FakeClient.created = [];
  setDb(undefined);
  vi.unstubAllEnvs();
});

describe('createAppPool', () => {
  it('conecta como app_user no DSQL com TLS verificado e usa a senha (token) de cada conexão nova', async () => {
    const { pool } = makePool({ now: 0 });
    const conn = await pool.connect();
    expect(await conn.query('SELECT 1 AS ok')).toEqual({ rows: [{ ok: 1 }], rowCount: 1 });
    conn.release();

    const [client] = FakeClient.created;
    expect(client?.config).toMatchObject({
      host: target.endpoint,
      port: 5432,
      database: 'postgres',
      user: 'app_user',
      ssl: { rejectUnauthorized: true },
      max: POOL.max,
      idleTimeoutMillis: POOL.maxIdleMs,
      maxLifetimeSeconds: POOL.maxAgeMs / 1000,
    });
    expect(client?.password).toBe('token-1');
  });

  it('reaproveita a mesma conexão entre invocações', async () => {
    const clock = { now: 0 };
    const { pool } = makePool(clock);
    const first = await pool.connect();
    first.release();
    clock.now = POOL.maxIdleMs - 1;
    const second = await pool.connect();
    await second.query('SELECT 2');
    second.release();
    expect(FakeClient.created).toHaveLength(1);
    expect(FakeClient.created[0]?.queries).toEqual(['SELECT 2']);
  });

  it('troca a conexão parada há 4 min ou mais por uma nova, com outro token', async () => {
    const clock = { now: 0 };
    const { pool, signed } = makePool(clock);
    (await pool.connect()).release();
    clock.now = POOL.maxIdleMs;
    const conn = await pool.connect();
    await conn.query('SELECT 1');
    conn.release();
    expect(FakeClient.created).toHaveLength(2);
    expect(FakeClient.created[0]?.ended).toBe(true);
    expect(FakeClient.created[1]?.queries).toEqual(['SELECT 1']);
    expect(signed()).toBe(2);
  });

  it('troca a conexão com 50 min de vida mesmo se ela foi usada há pouco', async () => {
    const clock = { now: 0 };
    const { pool } = makePool(clock);
    for (clock.now = 0; clock.now < POOL.maxAgeMs; clock.now += 60_000) (await pool.connect()).release();
    expect(FakeClient.created).toHaveLength(1);
    (await pool.connect()).release();
    expect(FakeClient.created).toHaveLength(2);
    expect(FakeClient.created[0]?.ended).toBe(true);
  });

  it('erro numa conexão parada não derruba o processo, e a próxima requisição abre outra', async () => {
    const { pool, onError } = makePool({ now: 0 });
    (await pool.connect()).release();
    FakeClient.created[0]?.emit('error', new Error('Connection terminated unexpectedly'));
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Connection terminated unexpectedly' }));
    (await pool.connect()).release();
    expect(FakeClient.created).toHaveLength(2);
  });

  it('erro numa conexão emprestada não derruba o processo, e ela é fechada ao ser devolvida', async () => {
    const { pool, onError } = makePool({ now: 0 });
    const conn = await pool.connect();
    FakeClient.created[0]?.emit('error', new Error('read ECONNRESET'));
    expect(onError).toHaveBeenCalledOnce();
    conn.release();
    expect(FakeClient.created[0]?.ended).toBe(true);
    (await pool.connect()).release();
    expect(FakeClient.created).toHaveLength(2);
  });
});

describe('getDb e setDb', () => {
  it('getDb cria o pool uma vez, a partir de DSQL_ENDPOINT, sem conectar', () => {
    vi.stubEnv('DSQL_ENDPOINT', target.endpoint);
    const db = getDb();
    expect(getDb()).toBe(db);
  });

  it('getDb sem DSQL_ENDPOINT explica o que falta', () => {
    vi.stubEnv('DSQL_ENDPOINT', '');
    expect(() => getDb()).toThrow(/DSQL_ENDPOINT/);
  });

  it('setDb injeta outro Db (PGlite nos testes de integração)', () => {
    const fake: Db = { connect: () => Promise.reject(new Error('não usado')) };
    setDb(fake);
    expect(getDb()).toBe(fake);
  });
});
