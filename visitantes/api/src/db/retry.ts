// Transação com nova tentativa em conflito otimista do Aurora DSQL.
//
// No DSQL, duas transações que mexem na mesma linha (ou uma exclui a etapa em que a outra insere um
// visitante) não esperam uma pela outra: a segunda falha, em geral no COMMIT, com SQLSTATE 40001.
// O código OC000 ou OC001 vem só na mensagem ("change conflicts with another transaction (OC000)"),
// como a tarefa 2.2 conferiu no cluster real. Por isso o COMMIT fica dentro do bloco repetido.
//
// `fn` pode rodar até 3 vezes. Ela não deve ter efeito fora do banco (e-mail, por exemplo): faça
// isso depois que `withTx` retornar.
import { setTimeout as sleepMs } from 'node:timers/promises';
import type { Db, SqlClient } from './client.ts';

/** Tentativas no total: a primeira e até 2 repetições. */
export const TX_MAX_ATTEMPTS = 3;
/** Antes de repetir, espera um tempo aleatório e uniforme entre 20 e 200 ms. */
export const TX_RETRY_MIN_DELAY_MS = 20;
export const TX_RETRY_MAX_DELAY_MS = 200;

export type TxOptions = {
  /** Número em [0, 1). Padrão: `Math.random`. */
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

const OC_IN_MESSAGE = /\bOC00[01]\b/;

/**
 * Conflito otimista do DSQL: SQLSTATE 40001.
 *
 * Defesa: um erro sem SQLSTATE do servidor (por exemplo, embrulhado por outra camada) também conta
 * se a mensagem citar OC000 ou OC001. A mensagem não é lida quando o servidor mandou outro SQLSTATE,
 * porque ela pode trazer dado do usuário (22P02: `invalid input syntax for type uuid: "OC000"`).
 */
export function isOptimisticConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === '40001') return true;
  return !isServerError(error) && typeof message === 'string' && OC_IN_MESSAGE.test(message);
}

/**
 * A conexão caiu: erro de rede ou do driver (sem `severity`, como ECONNRESET ou "Connection
 * terminated unexpectedly") ou o servidor encerrou a sessão (severity FATAL ou PANIC).
 */
export function isConnectionError(error: unknown): boolean {
  if (!isServerError(error)) return true;
  const { severity } = error as { severity: string };
  return severity === 'FATAL' || severity === 'PANIC';
}

/** Espera antes da próxima tentativa, em ms. */
export function retryDelayMs(random: () => number = Math.random): number {
  return TX_RETRY_MIN_DELAY_MS + random() * (TX_RETRY_MAX_DELAY_MS - TX_RETRY_MIN_DELAY_MS);
}

/**
 * Roda `fn` entre BEGIN e COMMIT numa conexão de `db`. Em erro, faz ROLLBACK e:
 * - repete com outra transação se for conflito otimista (em qualquer comando, inclusive no COMMIT),
 *   até `TX_MAX_ATTEMPTS` tentativas no total, e depois relança o último erro (o errors.ts da 7.2
 *   transforma 40001 em 503 com `isOptimisticConflict`);
 * - repete se o próprio BEGIN falhou porque a conexão do pool tinha caído (nada rodou ainda);
 * - relança qualquer outro erro na hora, sem nova tentativa.
 * A conexão volta ao pool, ou é fechada se o ROLLBACK falhar.
 */
export async function withTx<T>(db: Db, fn: (tx: SqlClient) => Promise<T>, options: TxOptions = {}): Promise<T> {
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? ((ms: number) => sleepMs(ms));
  for (let attempt = 1; ; attempt++) {
    const conn = await db.connect();
    let began = false;
    let broken = false;
    try {
      await conn.query('BEGIN');
      began = true;
      const result = await fn(conn);
      await conn.query('COMMIT');
      return result;
    } catch (error) {
      broken = !(await rollback(conn));
      const retryable = isOptimisticConflict(error) || (!began && isConnectionError(error));
      if (!retryable || attempt >= TX_MAX_ATTEMPTS) throw error;
    } finally {
      conn.release(broken);
    }
    await sleep(retryDelayMs(random));
  }
}

/** Depois de um COMMIT que falhou o Postgres já encerrou a transação, e o ROLLBACK só gera um aviso. */
async function rollback(conn: SqlClient): Promise<boolean> {
  try {
    await conn.query('ROLLBACK');
    return true;
  } catch {
    return false;
  }
}

function isServerError(error: unknown): boolean {
  // pg e PGlite preenchem `severity` e `code` nos erros que vêm do servidor. Erros de rede do Node
  // também têm `code` (ECONNRESET, EPIPE), mas não `severity`.
  if (typeof error !== 'object' || error === null) return false;
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  return typeof code === 'string' && typeof severity === 'string';
}
