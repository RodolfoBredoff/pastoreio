// Acesso ao banco pela Lambda: pool do pg como `app_user`, com token IAM e TLS verificado.
//
// O pool fica no escopo do módulo e é reaproveitado entre invocações do mesmo ambiente da Lambda.
// Entre uma invocação e outra o ambiente fica congelado, e os timers do pg-pool não rodam. Por isso a
// idade e o tempo parado de cada conexão são conferidos na hora de emprestar: uma conexão que passou
// do limite é fechada e trocada por outra antes de ser usada.
//
// `withTx` (db/retry.ts) recebe um `Db`. Na Lambda é o pool daqui (`getDb()`); nos testes de
// integração (tarefa 7.6) pode ser um adaptador do PGlite, injetado com `setDb()`.
import pg from 'pg';
import {
  cachedToken,
  connectionConfig,
  dsqlTargetFromEnv,
  iamTokenSigner,
  type DsqlTarget,
  type TokenSource,
} from './dsql.ts';

export type Row = Record<string, unknown>;

export type QueryResult<R extends Row = Row> = { rows: R[]; rowCount: number | null };

/** O que repositórios e `withTx` usam de uma conexão. */
export interface SqlClient {
  query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>>;
}

/** Conexão emprestada. `release(true)` fecha a conexão em vez de devolvê-la ao pool. */
export interface DbConnection extends SqlClient {
  release(destroy?: boolean): void;
}

/** Fonte de conexões. */
export interface Db {
  connect(): Promise<DbConnection>;
}

export type AppPool = Db & { end(): Promise<void> };

/** Números do pool da Lambda. */
export const POOL = {
  /** A Lambda atende uma requisição por vez; 2 deixa uma consulta em paralelo sem abrir mais conexões. */
  max: 2,
  /** Conexão parada há mais de 4 min é fechada: fica abaixo dos 350 s de ociosidade que NATs da AWS toleram. */
  maxIdleMs: 4 * 60_000,
  /**
   * O DSQL encerra toda conexão com 60 min. Com 50 min sobra mais que os 5 min que uma transação
   * pode durar.
   */
  maxAgeMs: 50 * 60_000,
  /** Espera por conexão (nova ou do pool), bem abaixo dos 29 s da Lambda. */
  connectTimeoutMs: 5_000,
} as const;

export type AppPoolOptions = {
  /** Padrão: token de `dsql:DbConnect` guardado por 10 min (db/dsql.ts). */
  password?: TokenSource;
  /** Classe compatível com `pg.Client` usada pelo pool. Os testes passam uma falsa, sem rede. */
  Client?: pg.PoolConfig['Client'];
  now?: () => number;
  /** Erro de uma conexão que caiu. Padrão: uma linha JSON no log, só com mensagem e código. */
  onError?: (error: Error) => void;
};

/** Cria o pool do `app_user`. Não conecta nada até o primeiro `connect()`. */
export function createAppPool(target: DsqlTarget, options: AppPoolOptions = {}): AppPool {
  const now = options.now ?? Date.now;
  const onError = options.onError ?? logConnectionError;
  const password = options.password ?? cachedToken(iamTokenSigner(target, 'app_user'), { now });
  const pool = new pg.Pool({
    ...connectionConfig(target, 'app_user', password, 'visitantes-api'),
    max: POOL.max,
    idleTimeoutMillis: POOL.maxIdleMs,
    maxLifetimeSeconds: POOL.maxAgeMs / 1000,
    connectionTimeoutMillis: POOL.connectTimeoutMs,
    ...(options.Client === undefined ? {} : { Client: options.Client }),
  });

  const openedAt = new WeakMap<pg.PoolClient, number>();
  const releasedAt = new WeakMap<pg.PoolClient, number>();
  pool.on('connect', (client) => {
    openedAt.set(client, now());
  });
  // Erro numa conexão parada no pool: o pg-pool já a descartou. Sem este listener, o evento 'error'
  // sem tratamento derrubaria o processo.
  pool.on('error', (error) => onError(error));

  const isStale = (client: pg.PoolClient, t: number): boolean =>
    t - (openedAt.get(client) ?? t) >= POOL.maxAgeMs || t - (releasedAt.get(client) ?? t) >= POOL.maxIdleMs;

  return {
    async connect() {
      // Cada volta fecha uma conexão velha; depois de `max` voltas só sobra conexão nova.
      for (let discarded = 0; ; discarded++) {
        const client = await pool.connect();
        if (discarded < POOL.max && isStale(client, now())) {
          client.release(true);
          continue;
        }
        return wrap(client);
      }
    },
    end: () => pool.end(),
  };

  function wrap(client: pg.PoolClient): DbConnection {
    // Emprestada, a conexão sai da proteção do pool: um erro de rede entre duas queries emitiria
    // 'error' sem ouvinte. Aqui ele é registrado e a conexão é fechada ao ser devolvida.
    let failed = false;
    const onClientError = (error: Error) => {
      failed = true;
      onError(error);
    };
    client.on('error', onClientError);
    return {
      async query<R extends Row = Row>(text: string, params?: unknown[]) {
        const result = await client.query<R>(text, params);
        return { rows: result.rows, rowCount: result.rowCount };
      },
      release(destroy = false) {
        client.off('error', onClientError);
        releasedAt.set(client, now());
        client.release(destroy || failed);
      },
    };
  }
}

let current: Db | undefined;

/** Pool da Lambda, criado na primeira chamada a partir de `DSQL_ENDPOINT` e reaproveitado entre invocações. */
export function getDb(): Db {
  current ??= createAppPool(dsqlTargetFromEnv());
  return current;
}

/** Troca o `Db` devolvido por `getDb()` (testes de integração com PGlite). `undefined` volta ao pool padrão. */
export function setDb(db: Db | undefined): void {
  current = db;
}

function logConnectionError(error: Error): void {
  const code = (error as { code?: unknown }).code;
  console.error(
    JSON.stringify({
      level: 'warn',
      msg: 'db: conexão com o DSQL caiu e foi descartada',
      error: error.message,
      ...(typeof code === 'string' ? { code } : {}),
    }),
  );
}
