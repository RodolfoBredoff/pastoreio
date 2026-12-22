// Banco dos testes de integração: PGlite (Postgres em WASM) com as mesmas migrations do DSQL.
//
// Schema: `migrate()` de db/migrate.ts no dialeto `postgres`, o mesmo caminho que migrate.test.ts
// confere. Nesse dialeto:
// - `CREATE INDEX ASYNC` vira `CREATE INDEX` (`toPostgres`);
// - arquivos marcados com `-- migrate:dsql-only` são pulados (hoje só o 024, `AWS IAM GRANT`, que não
//   existe fora do DSQL);
// - `CREATE ROLE app_user` e os GRANTs (023, 025, 026) rodam como estão: o PGlite aceita os dois.
//
// Conexões: o `Db` daqui imita o pool da Lambda.
// - Cada `connect()` roda `SET ROLE app_user`, então a API testada tem só os privilégios da Lambda
//   (SELECT em organizations, nada em schema_migrations). Um GRANT esquecido falha aqui com 42501, e
//   não só em produção. O DSQL não aceita SET ROLE; isso existe só no PGlite.
// - O PGlite tem uma sessão só. Para que duas transações não se misturem nela, só uma conexão fica
//   emprestada por vez; outro `connect()` espera o `release()` (no máximo `CONNECT_WAIT_MS`, e então
//   falha dizendo que há conexão presa, como um `connect()` dentro de `withTx`).
// - Parâmetros e resultados passam pelas mesmas conversões do `pg` (prepareValue e pg.types): `count(*)`
//   chega como texto, `date` chega como Date, e um array JS num parâmetro jsonb falha como falharia no
//   DSQL. Sem isso o PGlite usaria as conversões próprias e o teste passaria com código que quebra na
//   Lambda.
// - `admin` roda como superusuário, para as fábricas e conferências. Também espera a conexão
//   emprestada ser devolvida.
//
// Uso num arquivo de teste:
//   const t = useTestDb();               // cria o banco no beforeAll, apaga as linhas no beforeEach
//   it('...', async () => { const org = await createOrg(t().admin); ... });
//
// Tempo medido no vitest (macOS): `createTestDb()` leva cerca de 0,8 s por arquivo (quase
// tudo é o initdb do PGlite; as 25 migrations levam uns 35 ms) e chega a 1,3 s com dois arquivos
// subindo em paralelo. `reset()` (um TRUNCATE de todas as tabelas) leva de 5 a 8 ms por teste e
// `seedOrg` uns 3 ms. `clone()` do PGlite custa uns 100 ms, mais que o TRUNCATE, por isso não é usado.
import { createRequire } from 'node:module';
import { PGlite, type ParserOptions } from '@electric-sql/pglite';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { setDb, type Db, type DbConnection, type QueryResult, type Row, type SqlClient } from '../db/client.ts';
import { loadMigrations, migrate, type MigrateResult } from '../db/migrate.ts';

/** Papel de banco da Lambda (db/migrations/023). */
export const APP_ROLE = 'app_user';
/** Espera máxima por uma conexão antes de acusar conexão presa. */
export const CONNECT_WAIT_MS = 2_000;

export type TestDb = {
  /** Conexões como `app_user`, como as da Lambda. `useTestDb` entrega este a `setDb`. */
  db: Db;
  /** Consultas como superusuário (fábricas, conferências e dados que a API não pode gravar). */
  admin: SqlClient;
  /** Resultado das migrations; `skipped` lista os arquivos dsql-only. */
  migrations: MigrateResult;
  /** Tabelas apagadas por `reset()`: todas do schema public, menos schema_migrations. */
  tables: readonly string[];
  /** Apaga as linhas de todas as tabelas. O schema e o papel continuam. */
  reset(): Promise<void>;
  close(): Promise<void>;
};

const require = createRequire(import.meta.url);
// Mesma conversão de parâmetros do pg: Date com fuso local, array JS como literal de array do
// Postgres, objeto com JSON.stringify e o resto com toString. Não está nos tipos do pacote.
const { prepareValue } = require('pg/lib/utils.js') as { prepareValue: (value: unknown) => unknown };

// Conversão dos resultados pelo pg.types de cada OID, consultada na hora (vale também para um
// setTypeParser feito pela API). O PGlite procura `parsers[oid]` antes dos conversores próprios.
const pgParsers: ParserOptions = new Proxy(
  {},
  {
    get: (_target, key) =>
      typeof key === 'string' && /^\d+$/.test(key) ? pg.types.getTypeParser(Number(key), 'text') : undefined,
  },
);

async function run<R extends Row>(pglite: PGlite, text: string, params?: unknown[]): Promise<QueryResult<R>> {
  const values = params?.map((value) => prepareValue(value));
  const result = await pglite.query<R>(text, values, { parsers: pgParsers });
  return { rows: result.rows, rowCount: result.rowCount ?? null };
}

/** Fila de uma vaga: quem chega espera o anterior devolver. */
function createLock(waitMs: number) {
  let tail: Promise<void> = Promise.resolve();
  return async function acquire(): Promise<() => void> {
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = tail;
    tail = previous.then(() => mine);
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), waitMs);
    });
    const outcome = await Promise.race([previous.then(() => 'ok' as const), timedOut]);
    clearTimeout(timer);
    if (outcome === 'timeout') {
      // Libera a vaga assim que o anterior devolver, para não travar quem vem depois.
      void previous.then(release);
      throw new Error(
        `PGlite de teste: connect() esperou ${waitMs} ms. Há uma conexão emprestada e não devolvida ` +
          '(release() esquecido, ou connect()/getDb() dentro de withTx).',
      );
    }
    return release;
  };
}

/** PGlite novo, com as migrations aplicadas no dialeto `postgres`. */
export async function createTestDb(): Promise<TestDb> {
  const pglite = await PGlite.create();
  const migrations = await migrate(pglite, { dialect: 'postgres', migrations: await loadMigrations() });
  const tables = (
    await pglite.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations'
        ORDER BY table_name`,
    )
  ).rows.map((r) => r.table_name);

  const acquire = createLock(CONNECT_WAIT_MS);
  /** Erro deixado por uma conexão (devolvida com transação aberta); sai no próximo uso do banco. */
  let pending: Error | undefined;

  const exclusive = async <T>(fn: () => Promise<T>): Promise<T> => {
    const unlock = await acquire();
    try {
      if (pending !== undefined) {
        const error = pending;
        pending = undefined;
        throw error;
      }
      return await fn();
    } finally {
      unlock();
    }
  };

  const admin: SqlClient = {
    query: <R extends Row = Row>(text: string, params?: unknown[]) => exclusive(() => run<R>(pglite, text, params)),
  };

  const db: Db = {
    async connect(): Promise<DbConnection> {
      const unlock = await acquire();
      try {
        if (pending !== undefined) {
          const error = pending;
          pending = undefined;
          throw error;
        }
        await pglite.query(`SET ROLE ${APP_ROLE}`);
      } catch (error) {
        unlock();
        throw error;
      }
      let released = false;
      return {
        query<R extends Row = Row>(text: string, params?: unknown[]) {
          if (released) return Promise.reject(new Error('PGlite de teste: query() depois de release()'));
          return run<R>(pglite, text, params);
        },
        release(destroy = false) {
          // O pg também lança erro num segundo release() da mesma conexão.
          if (released) throw new Error('PGlite de teste: release() chamado duas vezes');
          released = true;
          void (async () => {
            try {
              if (pglite.isInTransaction()) {
                await pglite.query('ROLLBACK');
                // Com destroy o chamador já sabe que a conexão quebrou; sem ele, é transação esquecida.
                if (!destroy) pending = new Error('PGlite de teste: conexão devolvida com transação aberta (faltou COMMIT ou ROLLBACK)');
              }
              await pglite.query('RESET ROLE');
            } catch (error) {
              pending = error instanceof Error ? error : new Error(String(error));
            } finally {
              unlock();
            }
          })();
        },
      };
    },
  };

  const truncate = tables.length === 0 ? null : `TRUNCATE ${tables.join(', ')}`;

  return {
    db,
    admin,
    migrations,
    tables,
    reset: () =>
      exclusive(async () => {
        if (truncate !== null) await pglite.query(truncate);
      }),
    close: () => exclusive(() => pglite.close()),
  };
}

/**
 * Registra os hooks do vitest no arquivo (ou `describe`) atual: cria o banco e faz `setDb` no
 * `beforeAll`, apaga as linhas no `beforeEach` e fecha no `afterAll`. Devolve um acesso ao banco,
 * para usar dentro dos testes e hooks.
 */
export function useTestDb(): () => TestDb {
  let current: TestDb | undefined;
  beforeAll(async () => {
    current = await createTestDb();
    setDb(current.db);
  }, 30_000);
  beforeEach(async () => {
    await current?.reset();
  });
  afterAll(async () => {
    setDb(undefined);
    await current?.close();
    current = undefined;
  });
  return () => {
    if (current === undefined) throw new Error('useTestDb: o banco só existe dentro de testes e hooks');
    return current;
  };
}
