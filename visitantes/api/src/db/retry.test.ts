import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Db, DbConnection, QueryResult, Row, SqlClient } from './client';
import {
  isConnectionError,
  isOptimisticConflict,
  retryDelayMs,
  TX_MAX_ATTEMPTS,
  TX_RETRY_MAX_DELAY_MS,
  TX_RETRY_MIN_DELAY_MS,
  withTx,
} from './retry';

/** Erro como o pg (e o PGlite) entregam quando vem do servidor. */
function dbError(code: string, message: string, severity = 'ERROR'): Error {
  return Object.assign(new Error(message), { code, severity });
}
const conflict = () => dbError('40001', 'change conflicts with another transaction, please retry: (OC000)');

/**
 * Db falso que registra cada comando como `c<conexão>:<sql>` e falha quando `failOn` devolve um erro.
 * `n` conta quantas vezes aquele comando já foi pedido, somando todas as conexões.
 */
class FakeDb implements Db {
  log: string[] = [];
  released: { conn: number; destroy: boolean }[] = [];
  private connections = 0;
  private seen = new Map<string, number>();
  private readonly failOn: (sql: string, n: number) => unknown;

  constructor(failOn: (sql: string, n: number) => unknown = () => undefined) {
    this.failOn = failOn;
  }

  async connect(): Promise<DbConnection> {
    const id = ++this.connections;
    return {
      query: async <R extends Row = Row>(sql: string): Promise<QueryResult<R>> => {
        const n = (this.seen.get(sql) ?? 0) + 1;
        this.seen.set(sql, n);
        this.log.push(`c${id}:${sql}`);
        const error = this.failOn(sql, n);
        if (error !== undefined) throw error;
        return { rows: [], rowCount: 0 };
      },
      release: (destroy = false) => {
        this.released.push({ conn: id, destroy });
      },
    };
  }
}

const UPDATE = "UPDATE visitors SET stage_id = 'b'";
const random = () => 0.5;
let sleep: Mock<(ms: number) => Promise<void>>;

beforeEach(() => {
  sleep = vi.fn(async () => {});
});

describe('withTx', () => {
  it('roda fn entre BEGIN e COMMIT e devolve o resultado', async () => {
    const db = new FakeDb();
    const result = await withTx(db, async (tx) => {
      await tx.query(UPDATE);
      return 'ok';
    }, { random, sleep });
    expect(result).toBe('ok');
    expect(db.log).toEqual(['c1:BEGIN', `c1:${UPDATE}`, 'c1:COMMIT']);
    expect(db.released).toEqual([{ conn: 1, destroy: false }]);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('repete em 40001 num comando de fn, com ROLLBACK e espera aleatória', async () => {
    const db = new FakeDb((sql, n) => (sql === UPDATE && n === 1 ? conflict() : undefined));
    const fn = vi.fn(async (tx: SqlClient) => {
      await tx.query(UPDATE);
      return 42;
    });
    expect(await withTx(db, fn, { random, sleep })).toBe(42);
    expect(db.log).toEqual([
      'c1:BEGIN', `c1:${UPDATE}`, 'c1:ROLLBACK',
      'c2:BEGIN', `c2:${UPDATE}`, 'c2:COMMIT',
    ]);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledExactlyOnceWith(110);
    expect(db.released).toEqual([{ conn: 1, destroy: false }, { conn: 2, destroy: false }]);
  });

  it('repete quando o conflito aparece no COMMIT', async () => {
    const db = new FakeDb((sql, n) => (sql === 'COMMIT' && n === 1 ? conflict() : undefined));
    expect(await withTx(db, async (tx) => (await tx.query(UPDATE)).rowCount, { random, sleep })).toBe(0);
    expect(db.log).toEqual([
      'c1:BEGIN', `c1:${UPDATE}`, 'c1:COMMIT', 'c1:ROLLBACK',
      'c2:BEGIN', `c2:${UPDATE}`, 'c2:COMMIT',
    ]);
    expect(sleep).toHaveBeenCalledOnce();
  });

  it('para depois de 3 tentativas e relança o 40001', async () => {
    const error = conflict();
    const db = new FakeDb((sql) => (sql === 'COMMIT' ? error : undefined));
    const fn = vi.fn(async () => {});
    await expect(withTx(db, fn, { random, sleep })).rejects.toBe(error);
    expect(TX_MAX_ATTEMPTS).toBe(3);
    expect(fn).toHaveBeenCalledTimes(3);
    expect(db.log.filter((l) => l.endsWith(':BEGIN'))).toHaveLength(3);
    expect(db.log.filter((l) => l.endsWith(':ROLLBACK'))).toHaveLength(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('não repete outros erros do banco nem erros da aplicação', async () => {
    const unique = dbError('23505', 'duplicate key value violates unique constraint "tags_organization_id_name_key_key"');
    const db = new FakeDb((sql) => (sql === UPDATE ? unique : undefined));
    await expect(withTx(db, async (tx) => tx.query(UPDATE), { random, sleep })).rejects.toBe(unique);
    expect(db.log).toEqual(['c1:BEGIN', `c1:${UPDATE}`, 'c1:ROLLBACK']);

    const appDb = new FakeDb();
    const appError = new Error('Este workflow está arquivado');
    await expect(withTx(appDb, async () => { throw appError; }, { random, sleep })).rejects.toBe(appError);
    expect(appDb.log).toEqual(['c1:BEGIN', 'c1:ROLLBACK']);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('depois de um erro que não se repete, para mesmo tendo tentativas sobrando', async () => {
    const unique = dbError('23505', 'duplicate key');
    const db = new FakeDb((sql, n) => (sql !== UPDATE ? undefined : n === 1 ? conflict() : unique));
    await expect(withTx(db, async (tx) => tx.query(UPDATE), { random, sleep })).rejects.toBe(unique);
    expect(db.log.filter((l) => l.endsWith(':BEGIN'))).toHaveLength(2);
    expect(sleep).toHaveBeenCalledOnce();
  });

  it('se o BEGIN falha porque a conexão caiu, fecha essa conexão e tenta em outra', async () => {
    const dropped = new Error('Connection terminated unexpectedly');
    const db = new FakeDb((sql, n) => {
      if (sql === 'BEGIN' && n === 1) return dropped;
      if (sql === 'ROLLBACK' && n === 1) return new Error('Client has encountered a connection error and is not queryable');
      return undefined;
    });
    expect(await withTx(db, async () => 'ok', { random, sleep })).toBe('ok');
    expect(db.log).toEqual(['c1:BEGIN', 'c1:ROLLBACK', 'c2:BEGIN', 'c2:COMMIT']);
    expect(db.released).toEqual([{ conn: 1, destroy: true }, { conn: 2, destroy: false }]);
  });

  it('não repete erro de conexão depois que fn começou (o resultado da transação é incerto)', async () => {
    const dropped = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    const db = new FakeDb((sql) => (sql === 'COMMIT' ? dropped : sql === 'ROLLBACK' ? dropped : undefined));
    await expect(withTx(db, async () => {}, { random, sleep })).rejects.toBe(dropped);
    expect(db.released).toEqual([{ conn: 1, destroy: true }]);
  });
});

describe('isOptimisticConflict', () => {
  it('reconhece o SQLSTATE 40001 e, sem SQLSTATE do servidor, OC000 ou OC001 na mensagem', () => {
    expect(isOptimisticConflict(conflict())).toBe(true);
    expect(isOptimisticConflict(dbError('40001', 'schema has been updated by another transaction (OC001)'))).toBe(true);
    expect(isOptimisticConflict(new Error('falhou: change conflicts with another transaction (OC001)'))).toBe(true);
  });

  it('não confunde outros erros, nem dado do usuário na mensagem de outro SQLSTATE', () => {
    expect(isOptimisticConflict(dbError('22P02', 'invalid input syntax for type uuid: "OC000"'))).toBe(false);
    expect(isOptimisticConflict(dbError('40P01', 'deadlock detected'))).toBe(false);
    expect(isOptimisticConflict(new Error('OC0001 não é código do DSQL'))).toBe(false);
    expect(isOptimisticConflict('40001')).toBe(false);
    expect(isOptimisticConflict(null)).toBe(false);
  });
});

describe('isConnectionError', () => {
  it('é erro de rede, do driver ou sessão encerrada pelo servidor', () => {
    expect(isConnectionError(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).toBe(true);
    expect(isConnectionError(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isConnectionError(dbError('57P01', 'terminating connection due to administrator command', 'FATAL'))).toBe(true);
    expect(isConnectionError(dbError('42601', 'syntax error at or near "BEGN"'))).toBe(false);
  });
});

describe('retryDelayMs', () => {
  it('fica entre 20 e 200 ms', () => {
    expect(TX_RETRY_MIN_DELAY_MS).toBe(20);
    expect(TX_RETRY_MAX_DELAY_MS).toBe(200);
    expect(retryDelayMs(() => 0)).toBe(20);
    expect(retryDelayMs(() => 0.5)).toBe(110);
    expect(retryDelayMs(() => 0.999_999)).toBeLessThan(200);
  });
});

describe('withTx no PGlite', () => {
  let pglite: PGlite;
  // Uma conexão só (o PGlite não tem pool); suficiente para conferir BEGIN, COMMIT e ROLLBACK de verdade
  const db: Db = {
    connect: async () => ({
      query: async <R extends Row = Row>(sql: string, params?: unknown[]) => {
        const r = await pglite.query<R>(sql, params);
        return { rows: r.rows, rowCount: r.affectedRows ?? null };
      },
      release: () => {},
    }),
  };

  beforeEach(async () => {
    pglite = new PGlite();
    await pglite.query('CREATE TABLE t (id int PRIMARY KEY)');
  });
  afterEach(async () => {
    await pglite.close();
  });

  it('grava o que fn fez quando tudo dá certo', async () => {
    await withTx(db, async (tx) => {
      await tx.query('INSERT INTO t VALUES ($1), ($2)', [1, 2]);
    });
    expect((await pglite.query('SELECT id FROM t ORDER BY id')).rows).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it('desfaz tudo quando um comando falha no meio', async () => {
    await pglite.query('INSERT INTO t VALUES (2)');
    await expect(
      withTx(db, async (tx) => {
        await tx.query('INSERT INTO t VALUES (1)');
        await tx.query('INSERT INTO t VALUES (2)');
      }),
    ).rejects.toMatchObject({ code: '23505' });
    expect((await pglite.query('SELECT id FROM t ORDER BY id')).rows).toEqual([{ id: 2 }]);
  });
});
