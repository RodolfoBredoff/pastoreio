// Gravação da migração da v1 no Aurora DSQL e relatório origem × destino (Ferramenta_Migração,
// tarefa 21.4; design "Ferramenta_Migração" e "Data Models"; Req. 14.1, 14.6 e 14.7).
//
// Uso, a partir de visitantes/ (o passo a passo da tarefa 21.5 está em migration/README.md):
//
//   npm run migrate:v1 -w @visitantes/migration -- --file <export.json> --sha256 <hex> \
//     [--dry-run | --report-only] [--target-org <id de destino> | --target-org <id da v1>=<id de destino> ...] \
//     [--warnings-file <caminho>] [--batch-rows <n>]
//
// O script empacota este arquivo com o esbuild (dist/run.mjs) e roda o resultado: o Node não resolve
// os imports sem extensão do pacote shared. Caminhos relativos em --file e --warnings-file valem a
// partir da pasta em que o npm foi chamado (INIT_CWD).
//
// Ambiente: `DSQL_ENDPOINT` (`terraform -chdir=infra output -raw dsql_endpoint`) e credenciais da AWS
// com `dsql:DbConnectAdmin` (`AWS_PROFILE=pastoreio`). A conexão é a do papel `admin`, como create-org.
//
// Passos, em todos os modos:
//   1. `readV1Export(--file, --sha256)`: confere o SHA-256 impresso por export-v1.sh e valida o export;
//   2. `mapV1` (puro);
//   3. conecta e lê o retrato do destino (`loadExisting`): organizações candidatas, usuários com os
//      mesmos e-mails ou `legacy_id`, workflows ativos dessas organizações e os `legacy_id` já gravados;
//   4. `reconcileWithExisting` (reconcile.ts): organização existente (`--target-org`), usuário com o
//      mesmo e-mail, nomes de workflow repetidos. Conflito (e-mail cadastrado em outra organização,
//      destino inexistente...) recusa tudo: sai com 1 sem gravar nada.
// Depois, conforme o modo:
//   - `--dry-run` (Req. 14.1): mostra as contagens por tabela (origem, mapeado, já no destino, a
//     gravar), o número de transações e os avisos, e sai com 0 sem gravar. A conexão é somente
//     leitura: cada transação abre com `BEGIN TRANSACTION READ ONLY` e qualquer comando que não seja
//     SELECT é bloqueado antes de chegar ao banco (`readOnlyDb`).
//   - gravação (sem opção de modo): grava as tabelas na ordem de `MAPPED_TABLES` (as chaves
//     estrangeiras antes de quem as usa), em lotes de até 2.500 linhas e 8 MiB de texto, cada lote na
//     sua transação (`withTx`, que repete em conflito otimista 40001), com
//     `INSERT ... VALUES (...), (...) ON CONFLICT (legacy_id) DO NOTHING`. Toda tabela gravada tem
//     `legacy_id uuid UNIQUE` no DDL (001, 002, 006, 007, 009, 016 e 019). Depois mostra o relatório.
//   - `--report-only`: só o relatório, com a mesma conexão somente leitura.
//
// Lotes: até `MAX_BATCH_ROWS` linhas (o DSQL recusa 3.001 linhas numa transação; 2.900 passaram) e
// até `MAX_BATCH_BYTES` de texto por transação (o limite do DSQL é 10 MB; 2.900 visitantes com 8,5 MiB
// de texto foram recusados). Os bytes contam todos os valores da linha: texto em UTF-8 (ids e datas
// também, como texto), 8 por número e 1 por booleano. Uma transação nunca mistura tabelas.
//
// Idempotência (Req. 14.7): os ids vêm de map-v1 (UUID v5 do id da v1) e o INSERT pula o que já tem o
// mesmo `legacy_id`. Rodar de novo, inclusive depois de uma parada no meio, só grava o que falta. A
// Organização e os usuários existentes reaproveitados recebem o `legacy_id` (só onde está vazio), e as
// execuções seguintes os encontram por ele. Rodar com um export mais novo grava só os registros novos:
// os já migrados não são atualizados.
//
// Relatório (Req. 14.6): por tabela, origem (contagem da v1), mapeado (linhas que têm de existir no
// destino), inseridas nesta execução, no destino (`count(*)` das linhas com esses ids, `legacy_id`
// preenchido e nas organizações de destino) e faltando. Se faltar alguma, sai com 3 e lista as tabelas.
//
// Códigos de saída:
//   0  tudo certo (dry-run sem conflito, ou gravação/relatório sem nada faltando; ou --help);
//   1  nada foi gravado: argumento inválido, arquivo ou SHA-256 errado, export inválido, falta de
//      DSQL_ENDPOINT ou de credenciais, conflito na reconciliação, erro antes do primeiro COMMIT;
//   2  a gravação parou no meio (parte dos lotes foi gravada) ou terminou sem conseguir ler o
//      relatório. Rodar o mesmo comando de novo completa; depois, --report-only confere;
//   3  o relatório encontrou linhas faltando no destino.
//
// Privacidade: a saída só tem ids, contagens e códigos de aviso. Nada de token, e-mail, telefone,
// nome ou texto de nota. A lista completa dos avisos vai para `--warnings-file` (permissão 600). Erros
// do banco aparecem só com a mensagem e o SQLSTATE (o `detail` do Postgres pode trazer valores).
//
// Convites: não são enviados aqui. Depois de validar, use `create-org --resend-invite` ou "Reenviar
// convite" na tela de usuários (tarefa 21.5).
//
// Testes: run.test.ts (PGlite com as migrations reais da API; nada chama a AWS).
import { chmod, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type pg from 'pg';
import { connectAdmin, dsqlTargetFromEnv } from '../../api/src/db/admin-connection.ts';
import type { Db, DbConnection, QueryResult, Row, SqlClient } from '../../api/src/db/client.ts';
import { withTx } from '../../api/src/db/retry.ts';
import { MAPPED_TABLES, mapV1, MapV1Error, type MappedData, type MappedTable, type WarningEntity } from './map-v1.ts';
import {
  PLAIN_TABLES,
  reconcileWithExisting,
  type ExistingActiveWorkflow,
  type ExistingOrganization,
  type ExistingState,
  type ExistingUser,
  type Link,
  type PlainTable,
  type Reconciliation,
  type TargetOrgs,
} from './reconcile.ts';
import { readV1Export, V1ExportError, type LoadedV1Export } from './v1-export.ts';

export const EXIT_OK = 0;
/** Nada foi gravado. */
export const EXIT_FAILED = 1;
/** Parte dos lotes foi gravada antes de uma falha. Rodar de novo é seguro. */
export const EXIT_PARTIAL = 2;
/** O relatório encontrou linhas faltando no destino. */
export const EXIT_MISSING = 3;

/** Linhas por transação. O DSQL recusa 3.001 (`54000`); 2.900 passaram na validação. */
export const MAX_BATCH_ROWS = 2_500;
/** Bytes de texto por transação. O DSQL recusa acima de 10 MB por transação (`54000`). */
export const MAX_BATCH_BYTES = 8 * 1024 * 1024;
/** Parâmetros por comando no protocolo do Postgres (contador de 16 bits). */
export const MAX_PARAMS = 65_535;
/** Ids por consulta nas leituras com `= ANY($1)`. */
export const READ_CHUNK = 5_000;

export const USAGE = `Grava no Sistema_Visitantes o export da v1 (Ferramenta_Migração) e compara origem e destino.

Uso, a partir de visitantes/:
  npm run migrate:v1 -w @visitantes/migration -- --file <export.json> --sha256 <hex> [opções]

Opções:
  --file <caminho>        Export baixado do S3 (aws s3 cp <uri> <caminho>)
  --sha256 <hex>          SHA-256 impresso por export-v1.sh; o arquivo é recusado se for diferente
  --dry-run               Lê, valida, mapeia e confere no destino, sem gravar nada
  --report-only           Só compara as contagens de origem e destino, sem gravar nada
  --target-org <id>       Grava a organização da v1 numa Organização que já existe (export com uma
                          organização só). Com várias: --target-org <id da v1>=<id de destino>, repetido
  --warnings-file <arq>   Grava a lista completa dos avisos (JSON, permissão 600)
  --batch-rows <n>        Linhas por transação (1 a ${MAX_BATCH_ROWS}; padrão ${MAX_BATCH_ROWS})
  -h, --help              Mostra esta ajuda

Ambiente: DSQL_ENDPOINT e credenciais da AWS com dsql:DbConnectAdmin (AWS_PROFILE=pastoreio).
Saída: 0 tudo certo; 1 nada foi gravado; 2 gravação parou no meio ou sem relatório (rode de novo);
3 o relatório encontrou linhas faltando no destino.`;

/** Erro do Operador (argumento, arquivo, conflito). A mensagem já é a da tela. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}

// ---------------------------------------------------------------------------
// Lotes
// ---------------------------------------------------------------------------

export type BatchLimits = { maxRows: number; maxBytes: number };

export const DEFAULT_LIMITS: BatchLimits = { maxRows: MAX_BATCH_ROWS, maxBytes: MAX_BATCH_BYTES };

/** Bytes de um valor no lote: texto em UTF-8, 8 por número, 1 por booleano, 0 por NULL. */
export function valueBytes(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8');
  if (typeof value === 'boolean') return 1;
  return 8;
}

export function rowBytes(row: object): number {
  let total = 0;
  for (const value of Object.values(row)) total += valueBytes(value);
  return total;
}

/**
 * Divide as linhas em lotes na ordem em que vêm, cada um com até `maxRows` linhas e até `maxBytes`
 * (`rowBytes`). Uma linha sozinha maior que `maxBytes` fica num lote só dela.
 */
export function planBatches<T extends object>(rows: readonly T[], limits: BatchLimits): T[][] {
  if (!Number.isInteger(limits.maxRows) || limits.maxRows < 1) throw new Error(`maxRows inválido: ${limits.maxRows}`);
  if (!(limits.maxBytes > 0)) throw new Error(`maxBytes inválido: ${limits.maxBytes}`);
  const batches: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const row of rows) {
    const size = rowBytes(row);
    if (current.length > 0 && (current.length >= limits.maxRows || bytes + size > limits.maxBytes)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(row);
    bytes += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * `INSERT INTO <tabela> (<colunas>) VALUES (...), (...) ON CONFLICT (legacy_id) DO NOTHING`, com um
 * parâmetro por valor. As colunas são as chaves da primeira linha; todas as linhas precisam ter as
 * mesmas (as linhas de map-v1 têm exatamente as colunas do DDL).
 */
export function insertStatement(table: MappedTable, rows: readonly object[]): { text: string; params: unknown[] } {
  if (!(MAPPED_TABLES as readonly string[]).includes(table)) throw new Error(`Tabela fora do mapeamento: ${table}`);
  const first = rows[0];
  if (first === undefined) throw new Error(`${table}: lote vazio`);
  const columns = Object.keys(first);
  for (const column of columns) if (!IDENT.test(column)) throw new Error(`${table}: coluna inválida ${JSON.stringify(column)}`);
  if (!columns.includes('legacy_id')) throw new Error(`${table}: linha sem legacy_id`);
  if (columns.length * rows.length > MAX_PARAMS) {
    throw new Error(`${table}: ${columns.length * rows.length} parâmetros num comando (máximo ${MAX_PARAMS})`);
  }
  const params: unknown[] = [];
  const tuples = rows.map((row) => {
    const record = row as Record<string, unknown>;
    if (Object.keys(record).length !== columns.length || columns.some((c) => !(c in record))) {
      throw new Error(`${table}: linhas com colunas diferentes no mesmo lote`);
    }
    const placeholders = columns.map((column) => {
      params.push(record[column]);
      return `$${params.length}`;
    });
    return `(${placeholders.join(', ')})`;
  });
  return {
    text: `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${tuples.join(', ')} ON CONFLICT (legacy_id) DO NOTHING`,
    params,
  };
}

const LINK_SQL: Readonly<Record<'organizations' | 'users', string>> = {
  organizations: 'UPDATE organizations SET legacy_id = $2 WHERE id = $1 AND legacy_id IS NULL',
  users: 'UPDATE users SET legacy_id = $2 WHERE id = $1 AND legacy_id IS NULL',
};

// ---------------------------------------------------------------------------
// Conexões
// ---------------------------------------------------------------------------

/**
 * `Db` de uma conexão só, para `withTx` (o mesmo de create-org): uma transação por vez na conexão
 * admin. Uma conexão devolvida com `release(true)` (o ROLLBACK falhou) não é mais usada.
 */
export function singleConnectionDb(client: SqlClient): Db {
  let lent = false;
  let broken = false;
  return {
    async connect(): Promise<DbConnection> {
      if (broken) throw new Error('A conexão com o banco caiu. Rode o comando de novo.');
      if (lent) throw new Error('migrate:v1: a conexão já está emprestada (connect() dentro de withTx)');
      lent = true;
      let released = false;
      return {
        query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
          if (released) return Promise.reject(new Error('migrate:v1: query() depois de release()'));
          return client.query<R>(text, params);
        },
        release(destroy = false) {
          if (released) return;
          released = true;
          lent = false;
          if (destroy) broken = true;
        },
      };
    },
  };
}

const READ_STATEMENT = /^\s*(?:SELECT|COMMIT|ROLLBACK)\b/i;
const BEGIN = /^\s*BEGIN\s*;?\s*$/i;

/** Comando bloqueado pela conexão somente leitura. */
export class ReadOnlyViolation extends Error {
  override name = 'ReadOnlyViolation';
}

/**
 * Conexões somente leitura para `--dry-run` e `--report-only`: o BEGIN de `withTx` vira
 * `BEGIN TRANSACTION READ ONLY` (o banco recusa escrita com 25006) e qualquer comando que não seja
 * SELECT, COMMIT ou ROLLBACK é recusado aqui, sem chegar ao banco.
 */
export function readOnlyDb(db: Db): Db {
  return {
    async connect(): Promise<DbConnection> {
      const conn = await db.connect();
      return {
        query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
          if (BEGIN.test(text)) return conn.query<R>('BEGIN TRANSACTION READ ONLY');
          if (!READ_STATEMENT.test(text)) {
            const verb = text.trim().split(/\s+/, 1)[0] ?? '';
            return Promise.reject(new ReadOnlyViolation(`Conexão somente leitura: comando ${verb.toUpperCase()} bloqueado`));
          }
          return conn.query<R>(text, params);
        },
        release: (destroy?: boolean) => conn.release(destroy),
      };
    },
  };
}

/** `SqlClient` sobre o `pg.Client` de `connectAdmin`. */
function pgSqlClient(client: pg.Client): SqlClient {
  return {
    async query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
      const result = await client.query<R>(text, params);
      return { rows: result.rows, rowCount: result.rowCount };
    },
  };
}

// ---------------------------------------------------------------------------
// Leituras do destino
// ---------------------------------------------------------------------------

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Retrato do destino para `reconcileWithExisting`. Só SELECTs; rode dentro de uma transação. */
export async function loadExisting(sql: SqlClient, mapped: MappedData, targets: TargetOrgs): Promise<ExistingState> {
  const orgIds = [...new Set([...targets.values(), ...mapped.organizations.map((o) => o.id)])];
  const orgLegacy = mapped.organizations.map((o) => o.legacy_id);
  const organizations = (
    await sql.query<{ id: string; legacy_id: string | null }>(
      `SELECT id::text AS id, legacy_id::text AS legacy_id FROM organizations
        WHERE id = ANY($1::uuid[]) OR legacy_id = ANY($2::uuid[])`,
      [orgIds, orgLegacy],
    )
  ).rows.map((r): ExistingOrganization => ({ id: r.id, legacy_id: r.legacy_id }));

  type UserRead = { id: string; organization_id: string; email_key: string; legacy_id: string | null };
  const users = new Map<string, ExistingUser>();
  const userSql = `SELECT id::text AS id, organization_id::text AS organization_id, email_key, legacy_id::text AS legacy_id
    FROM users WHERE `;
  const addUsers = (rows: readonly UserRead[]) => {
    for (const r of rows) users.set(r.id, { id: r.id, organization_id: r.organization_id, email_key: r.email_key, legacy_id: r.legacy_id });
  };
  for (const keys of chunks([...new Set(mapped.users.map((u) => u.email_key))], READ_CHUNK)) {
    addUsers((await sql.query<UserRead>(`${userSql}email_key = ANY($1::text[])`, [keys])).rows);
  }
  for (const ids of chunks(mapped.users.map((u) => u.legacy_id), READ_CHUNK)) {
    addUsers((await sql.query<UserRead>(`${userSql}legacy_id = ANY($1::uuid[])`, [ids])).rows);
  }

  const candidates = [...new Set([...orgIds, ...organizations.map((o) => o.id)])];
  const activeWorkflows = (
    await sql.query<{ organization_id: string; name_key: string }>(
      `SELECT organization_id::text AS organization_id, name_key FROM workflows
        WHERE unique_slot = 'active' AND organization_id = ANY($1::uuid[])`,
      [candidates],
    )
  ).rows.map((r): ExistingActiveWorkflow => ({ organization_id: r.organization_id, name_key: r.name_key }));

  const present = {} as Record<PlainTable, Set<string>>;
  for (const table of PLAIN_TABLES) {
    const found = new Set<string>();
    const rows: readonly { legacy_id: string }[] = mapped[table];
    for (const ids of chunks(rows.map((r) => r.legacy_id), READ_CHUNK)) {
      const result = await sql.query<{ legacy_id: string }>(
        `SELECT legacy_id::text AS legacy_id FROM ${table} WHERE legacy_id = ANY($1::uuid[])`,
        [ids],
      );
      for (const r of result.rows) found.add(r.legacy_id);
    }
    present[table] = found;
  }
  return { organizations, users: [...users.values()], activeWorkflows, present };
}

/**
 * Linhas no destino por tabela: as que têm os ids de `expected`, `legacy_id` preenchido e estão nas
 * organizações de destino (em `organizations`, o próprio id). Só SELECTs.
 */
export async function countDestination(sql: SqlClient, rec: Reconciliation): Promise<Record<MappedTable, number>> {
  const counts = {} as Record<MappedTable, number>;
  for (const table of MAPPED_TABLES) {
    let total = 0;
    for (const ids of chunks(rec.expected[table], READ_CHUNK)) {
      const result =
        table === 'organizations'
          ? await sql.query<{ n: number }>(
              'SELECT count(*)::int AS n FROM organizations WHERE id = ANY($1::uuid[]) AND legacy_id IS NOT NULL',
              [ids],
            )
          : await sql.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM ${table}
                WHERE id = ANY($1::uuid[]) AND legacy_id IS NOT NULL AND organization_id = ANY($2::uuid[])`,
              [ids, rec.organizationIds],
            );
      total += Number(result.rows[0]?.n ?? 0);
    }
    counts[table] = total;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Gravação
// ---------------------------------------------------------------------------

export type WriteOptions = {
  limits?: BatchLimits;
  /** Progresso, uma linha por lote (só tabela, números e bytes) */
  log?: (line: string) => void;
};

export type WriteResult = {
  inserted: Record<MappedTable, number>;
  /** Linhas existentes que receberam o `legacy_id` */
  linked: { organizations: number; users: number };
  /** Transações confirmadas */
  committed: number;
};

/** Falha no meio da gravação. `result` tem o que já foi confirmado. */
export class WriteError extends Error {
  override name = 'WriteError';
  constructor(
    readonly table: MappedTable,
    readonly batch: number,
    readonly batches: number,
    readonly result: WriteResult,
    readonly reason: unknown,
  ) {
    super(`${table}, lote ${batch}/${batches}: ${errorText(reason)}`);
  }
}

function emptyCounts(): Record<MappedTable, number> {
  return Object.fromEntries(MAPPED_TABLES.map((t) => [t, 0])) as Record<MappedTable, number>;
}

const DECIMAL = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

/** Tamanho para a tela: KiB abaixo de 1 MiB. */
function mib(bytes: number): string {
  return bytes < 1_048_576 ? `${DECIMAL.format(bytes / 1024)} KiB` : `${DECIMAL.format(bytes / 1_048_576)} MiB`;
}

/**
 * Grava a reconciliação: tabela por tabela na ordem de `MAPPED_TABLES`; em cada uma, primeiro os
 * `legacy_id` das linhas existentes (organizations e users) e depois os INSERTs. Cada lote é uma
 * transação (`withTx`). Lança `WriteError` na primeira falha, com o que já foi confirmado.
 */
export async function writeMigration(db: Db, rec: Reconciliation, options: WriteOptions = {}): Promise<WriteResult> {
  if (rec.conflicts.length > 0) throw new Error('writeMigration: a reconciliação tem conflitos');
  const limits = options.limits ?? DEFAULT_LIMITS;
  const log = options.log ?? (() => {});
  const result: WriteResult = { inserted: emptyCounts(), linked: { organizations: 0, users: 0 }, committed: 0 };

  for (const table of MAPPED_TABLES) {
    if (table === 'organizations' || table === 'users') {
      const linkBatches = planBatches<Link>(rec.links[table], limits);
      for (const [i, batch] of linkBatches.entries()) {
        try {
          const n = await withTx(db, async (tx) => {
            let changed = 0;
            for (const link of batch) changed += (await tx.query(LINK_SQL[table], [link.id, link.legacy_id])).rowCount ?? 0;
            return changed;
          });
          result.linked[table] += n;
          result.committed++;
          log(`${table}: ${n} linha(s) existente(s) receberam o legacy_id`);
        } catch (error) {
          throw new WriteError(table, i + 1, linkBatches.length, result, error);
        }
      }
    }

    const rows: readonly object[] = rec.rows[table];
    const batches = planBatches(rows, limits);
    for (const [i, batch] of batches.entries()) {
      try {
        const statement = insertStatement(table, batch);
        const n = await withTx(db, async (tx) => (await tx.query(statement.text, statement.params)).rowCount ?? 0);
        result.inserted[table] += n;
        result.committed++;
        const bytes = batch.reduce((sum, row) => sum + rowBytes(row), 0);
        log(`${table}: lote ${i + 1}/${batches.length} (${batch.length} linha(s), ${mib(bytes)}): ${n} inserida(s)`);
      } catch (error) {
        throw new WriteError(table, i + 1, batches.length, result, error);
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Relatório
// ---------------------------------------------------------------------------

export type TableCount = {
  table: MappedTable;
  /** Registros na v1 (para notes, eventos `note`; para visitor_events, os outros eventos) */
  source: number;
  /** Linhas que têm de existir no destino */
  mapped: number;
  /** Já no destino antes de gravar (retrato) */
  alreadyPresent: number;
  /** Linhas novas que seriam inseridas (dry-run) */
  toInsert: number;
  /** Inseridas nesta execução (só na gravação) */
  inserted: number | null;
  /** Encontradas no destino (gravação e relatório) */
  destination: number | null;
  /** mapped − destination */
  missing: number | null;
};

/** Contagens por tabela. `destination` e `inserted` vêm da gravação ou do relatório, se houver. */
export function compareCounts(
  mapped: MappedData,
  rec: Reconciliation,
  destination?: Record<MappedTable, number>,
  inserted?: Record<MappedTable, number>,
): TableCount[] {
  return MAPPED_TABLES.map((table) => {
    const rows: readonly { legacy_id: string }[] = rec.rows[table];
    const present = rec.alreadyPresent[table];
    const toInsert = table === 'organizations' || table === 'users' ? rows.length : rows.length - present;
    const expected = rec.expected[table].length;
    const found = destination?.[table] ?? null;
    return {
      table,
      source: mapped.counts[table].source,
      mapped: expected,
      alreadyPresent: present,
      toInsert,
      inserted: inserted?.[table] ?? null,
      destination: found,
      missing: found === null ? null : Math.max(0, expected - found),
    };
  });
}

/** Tabelas com linhas faltando no destino. */
export function missingTables(counts: readonly TableCount[]): TableCount[] {
  return counts.filter((c) => c.missing !== null && c.missing > 0);
}

/** Tabela de texto alinhada: primeira coluna à esquerda, as outras à direita. */
export function formatTable(headers: readonly string[], rows: readonly (readonly (string | number)[])[]): string[] {
  const cells = [headers, ...rows].map((r) => r.map(String));
  const widths = headers.map((_, i) => Math.max(...cells.map((r) => (r[i] ?? '').length)));
  return cells.map((r) => r.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join('  ').trimEnd());
}

type AnyWarning = { entity: WarningEntity; legacyId: string; code: string; message: string };

export function allWarnings(mapped: MappedData, rec: Reconciliation): AnyWarning[] {
  return [...mapped.warnings, ...rec.warnings];
}

/** Quantidade de avisos por código, em ordem alfabética. */
export function warningSummary(warnings: readonly AnyWarning[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const w of warnings) counts.set(w.code, (counts.get(w.code) ?? 0) + 1);
  return [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Grava a lista completa dos avisos em JSON, com permissão 600 (também se o arquivo já existia). */
export async function writeWarningsFile(path: string, loaded: LoadedV1Export, warnings: readonly AnyWarning[]): Promise<void> {
  const body = JSON.stringify({ exportSha256: loaded.sha256, exportedAt: loaded.data.exportedAt, warnings }, null, 2);
  await writeFile(path, `${body}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

// ---------------------------------------------------------------------------
// Linha de comando
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;

export type Mode = 'dry-run' | 'write' | 'report';

/** `--target-org`: `v1` NULL é a forma curta (export com uma organização só). */
export type TargetOrgSpec = { v1: string | null; dest: string };

export type CliArgs =
  | { mode: 'help' }
  | {
      mode: Mode;
      file: string;
      sha256: string;
      targetOrgs: TargetOrgSpec[];
      warningsFile: string | null;
      batchRows: number;
    };

const OPTIONS = {
  file: { type: 'string' },
  sha256: { type: 'string' },
  'dry-run': { type: 'boolean' },
  'report-only': { type: 'boolean' },
  'target-org': { type: 'string', multiple: true },
  'warnings-file': { type: 'string' },
  'batch-rows': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

function argsError(error: unknown): CliError {
  const code = (error as { code?: unknown }).code;
  const message = error instanceof Error ? error.message : String(error);
  const quoted = /'([^']*)'/.exec(message)?.[1];
  switch (code) {
    case 'ERR_PARSE_ARGS_UNKNOWN_OPTION':
      return new CliError(`Opção desconhecida${quoted === undefined ? '' : `: ${quoted}`}.`);
    case 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE':
      return new CliError(`Valor ausente ou inválido${quoted === undefined ? '' : ` em ${quoted.split(' ')[0]}`}.`);
    case 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL':
      return new CliError(`Argumento inesperado${quoted === undefined ? '' : `: "${quoted}"`}.`);
    default:
      return new CliError(`Argumentos inválidos (${message}).`);
  }
}

function parseTargetOrg(value: string): TargetOrgSpec {
  const [left, right, ...rest] = value.trim().split('=');
  const message = `--target-org: use <id de destino> ou <id da organização da v1>=<id de destino> (UUIDs), não ${JSON.stringify(value)}`;
  if (rest.length > 0 || left === undefined) throw new CliError(message);
  if (right === undefined) {
    if (!UUID.test(left)) throw new CliError(message);
    return { v1: null, dest: left.toLowerCase() };
  }
  if (!UUID.test(left) || !UUID.test(right)) throw new CliError(message);
  return { v1: left.toLowerCase(), dest: right.toLowerCase() };
}

function readOptions(argv: readonly string[]) {
  try {
    return parseArgs({ args: [...argv], options: OPTIONS, strict: true, allowPositionals: false }).values;
  } catch (error) {
    throw argsError(error);
  }
}

/** Lê e valida os argumentos, sem tocar em arquivo nem banco. Lança `CliError`. */
export function parseCliArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): CliArgs {
  const values = readOptions(argv);
  if (values.help === true) return { mode: 'help' };
  if (values['dry-run'] === true && values['report-only'] === true) throw new CliError('Use --dry-run ou --report-only, não os dois.');
  const file = values.file?.trim() ?? '';
  if (file === '') throw new CliError('--file: informe o caminho do export baixado do S3.');
  const sha256 = values.sha256?.trim().toLowerCase() ?? '';
  if (!SHA256.test(sha256)) throw new CliError('--sha256: informe os 64 caracteres hexadecimais impressos por export-v1.sh.');
  let batchRows = MAX_BATCH_ROWS;
  if (values['batch-rows'] !== undefined) {
    const raw = values['batch-rows'].trim();
    batchRows = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isInteger(batchRows) || batchRows < 1 || batchRows > MAX_BATCH_ROWS) {
      throw new CliError(`--batch-rows: informe um inteiro de 1 a ${MAX_BATCH_ROWS}.`);
    }
  }
  const targetOrgs = (values['target-org'] ?? []).map(parseTargetOrg);
  if (targetOrgs.some((t) => t.v1 === null) && targetOrgs.length > 1) {
    throw new CliError('--target-org: com mais de um destino, use sempre <id da v1>=<id de destino>.');
  }
  const base = env['INIT_CWD'] ?? process.cwd();
  const warningsFile = values['warnings-file']?.trim();
  return {
    mode: values['dry-run'] === true ? 'dry-run' : values['report-only'] === true ? 'report' : 'write',
    file: resolve(base, file),
    sha256,
    targetOrgs,
    warningsFile: warningsFile === undefined || warningsFile === '' ? null : resolve(base, warningsFile),
    batchRows,
  };
}

/** `--target-org` contra o export: a forma curta só vale com uma organização. */
export function resolveTargetOrgs(specs: readonly TargetOrgSpec[], mapped: MappedData): Map<string, string> {
  const targets = new Map<string, string>();
  for (const spec of specs) {
    let v1 = spec.v1;
    if (v1 === null) {
      const only = mapped.organizations.length === 1 ? mapped.organizations[0] : undefined;
      if (only === undefined) {
        throw new CliError(
          `--target-org: o export tem ${mapped.organizations.length} organizações; use --target-org <id da v1>=<id de destino>.`,
        );
      }
      v1 = only.legacy_id;
    }
    if (targets.has(v1)) throw new CliError(`--target-org: a organização ${v1} da v1 aparece mais de uma vez.`);
    targets.set(v1, spec.dest);
  }
  return targets;
}

/** Conexão admin já aberta. `label` aparece na saída (o endpoint do cluster). */
export type CliConnection = { db: Db; close: () => Promise<void>; label: string };

export type CliIo = {
  /** Chamado só depois de ler e validar o export. */
  connect: () => Promise<CliConnection>;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Epoch ms: o `now` de mapV1 */
  now: () => number;
  /** Lotes menores nos testes. Padrão: `DEFAULT_LIMITS` com `--batch-rows`. */
  limits?: Partial<BatchLimits>;
};

function errorText(error: unknown): string {
  if (error instanceof CliError || error instanceof WriteError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? `${message} (SQLSTATE ${code})` : message;
}

/** O JSON.parse do Node cita um trecho do arquivo na mensagem; aqui só a primeira parte fica. */
function exportErrorText(error: unknown): string {
  if (error instanceof V1ExportError && error.message.startsWith('Export da v1 não é JSON válido')) {
    return 'Export da v1 não é JSON válido.';
  }
  if (error instanceof V1ExportError || error instanceof MapV1Error) return error.message;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'ENOENT') return 'Arquivo do export não encontrado (--file).';
  if (code === 'EACCES') return 'Sem permissão para ler o arquivo do export (--file).';
  return errorText(error);
}

const MODE_LABEL: Readonly<Record<Mode, string>> = {
  'dry-run': 'Dry-run',
  write: 'Gravação',
  report: 'Relatório',
};

function printExport(io: CliIo, loaded: LoadedV1Export): void {
  const { data } = loaded;
  io.out(`Export da v1: ${loaded.bytes} bytes, SHA-256 conferido (${loaded.sha256}).`);
  io.out(`Lido em ${data.exportedAt} do banco ${data.source.database} (Postgres ${data.source.serverVersion}), numa transação somente leitura.`);
}

function printReconciliation(io: CliIo, rec: Reconciliation): void {
  for (const org of rec.organizations) {
    const how =
      org.how === 'new' ? 'nova' : org.how === 'migrated' ? 'já migrada antes' : 'existente, escolhida com --target-org';
    io.out(`Organização da v1 ${org.legacyId} → destino ${org.id} (${how}).`);
  }
  const reused = rec.users.filter((u) => u.how === 'reused');
  if (reused.length > 0) {
    io.out(`Usuários reaproveitados (e-mail já cadastrado na organização de destino): ${reused.length}.`);
    for (const u of reused) io.out(`  usuário da v1 ${u.legacyId} → usuário existente ${u.id}`);
  }
}

function printWarnings(io: CliIo, warnings: readonly AnyWarning[], file: string | null): void {
  if (warnings.length === 0) {
    io.out('Avisos: nenhum.');
    return;
  }
  io.out(`Avisos: ${warnings.length} (por código; a lista completa ${file === null ? 'sai com --warnings-file <caminho>' : `está em ${file}`}).`);
  for (const [code, n] of warningSummary(warnings)) io.out(`  ${code}: ${n}`);
}

function printBreakdown(io: CliIo, mapped: MappedData): void {
  const { users, workflows, visitor_events: events } = mapped.counts;
  io.out(`users: ${users.gestor} Gestor(es) e ${users.acolhedor} Acolhedor(es), todos convidados e sem senha.`);
  io.out(`workflows: ${workflows.archived} arquivado(s).`);
  const t = events.byType;
  io.out(
    `visitor_events por tipo (origem/mapeado): created ${t.created.source}/${t.created.mapped}, ` +
      `moved ${t.moved.source}/${t.moved.mapped}, edited ${t.edited.source}/${t.edited.mapped}.`,
  );
}

function printPlan(io: CliIo, counts: readonly TableCount[], rec: Reconciliation, limits: BatchLimits): void {
  const lines = formatTable(
    ['tabela', 'origem', 'mapeado', 'já no destino', 'a gravar'],
    counts.map((c) => [c.table, c.source, c.mapped, c.alreadyPresent, c.toInsert]),
  );
  for (const line of lines) io.out(line);
  let transactions = 0;
  for (const table of MAPPED_TABLES) transactions += planBatches<object>(rec.rows[table], limits).length;
  transactions += planBatches(rec.links.organizations, limits).length + planBatches(rec.links.users, limits).length;
  io.out(
    `A gravação usaria ${transactions} transação(ões), cada uma com até ${limits.maxRows} linhas e ${mib(limits.maxBytes)} de texto, ` +
      'com INSERT ... ON CONFLICT (legacy_id) DO NOTHING.',
  );
  if (rec.links.organizations.length + rec.links.users.length > 0) {
    io.out(
      `Linhas existentes que receberiam o legacy_id da v1: ${rec.links.organizations.length} organização(ões) e ` +
        `${rec.links.users.length} usuário(s).`,
    );
  }
}

function printReport(io: CliIo, counts: readonly TableCount[], withInserted: boolean): number {
  const headers = withInserted
    ? ['tabela', 'origem', 'mapeado', 'inseridas agora', 'no destino', 'faltando']
    : ['tabela', 'origem', 'mapeado', 'no destino', 'faltando'];
  const rows = counts.map((c) =>
    withInserted
      ? [c.table, c.source, c.mapped, c.inserted ?? 0, c.destination ?? 0, c.missing ?? 0]
      : [c.table, c.source, c.mapped, c.destination ?? 0, c.missing ?? 0],
  );
  for (const line of formatTable(headers, rows)) io.out(line);
  const missing = missingTables(counts);
  if (missing.length === 0) {
    io.out('Destino confere: todas as linhas mapeadas estão no destino.');
    return EXIT_OK;
  }
  io.err(`Faltam linhas no destino: ${missing.map((c) => `${c.table} (${c.missing})`).join(', ')}.`);
  io.err('Rode a gravação de novo (só grava o que falta) e depois --report-only. Se continuar faltando, não siga para a 21.5.');
  return EXIT_MISSING;
}

async function execute(
  args: Extract<CliArgs, { mode: Mode }>,
  loaded: LoadedV1Export,
  mapped: MappedData,
  targets: TargetOrgs,
  conn: CliConnection,
  io: CliIo,
): Promise<number> {
  const limits: BatchLimits = { maxRows: args.batchRows, maxBytes: MAX_BATCH_BYTES, ...io.limits };
  const db = args.mode === 'write' ? conn.db : readOnlyDb(conn.db);
  io.out(`${MODE_LABEL[args.mode]} em ${conn.label}.`);

  const existing = await withTx(readOnlyDb(conn.db), (tx) => loadExisting(tx, mapped, targets));
  const rec = reconcileWithExisting(mapped, existing, { targetOrgs: targets });
  const warnings = allWarnings(mapped, rec);
  if (args.warningsFile !== null) await writeWarningsFile(args.warningsFile, loaded, warnings);
  printReconciliation(io, rec);
  printWarnings(io, warnings, args.warningsFile);

  if (rec.conflicts.length > 0) {
    io.err(`Conflitos com o destino: ${rec.conflicts.length}. Nada foi gravado.`);
    for (const c of rec.conflicts) io.err(`  ${c.code}: ${c.message}`);
    return EXIT_FAILED;
  }

  if (args.mode === 'dry-run') {
    printPlan(io, compareCounts(mapped, rec), rec, limits);
    printBreakdown(io, mapped);
    io.out('Dry-run: nada foi gravado.');
    return EXIT_OK;
  }

  if (args.mode === 'report') {
    const destination = await withTx(db, (tx) => countDestination(tx, rec));
    const code = printReport(io, compareCounts(mapped, rec, destination), false);
    printBreakdown(io, mapped);
    return code;
  }

  let written: WriteResult;
  try {
    written = await writeMigration(db, rec, { limits, log: (line) => io.out(line) });
  } catch (error) {
    if (!(error instanceof WriteError)) throw error;
    io.err(`A gravação parou em ${error.message}`);
    if (error.result.committed === 0) {
      io.err('Nada foi gravado.');
      return EXIT_FAILED;
    }
    io.err(
      `${error.result.committed} transação(ões) já foram confirmadas. Rode o mesmo comando de novo: o que já foi gravado ` +
        'é pulado (ON CONFLICT (legacy_id) DO NOTHING) e só o resto entra. Depois confira com --report-only.',
    );
    return EXIT_PARTIAL;
  }
  let destination: Record<MappedTable, number>;
  try {
    destination = await withTx(readOnlyDb(conn.db), (tx) => countDestination(tx, rec));
  } catch (error) {
    const total = MAPPED_TABLES.reduce((sum, t) => sum + written.inserted[t], 0);
    io.err(`A gravação terminou (${total} linha(s) inserida(s)), mas o relatório falhou: ${errorText(error)}`);
    io.err('Confira com --report-only.');
    return EXIT_PARTIAL;
  }
  const code = printReport(io, compareCounts(mapped, rec, destination, written.inserted), true);
  printBreakdown(io, mapped);
  io.out(
    'Convites não foram enviados. Depois de conferir, envie com "Reenviar convite" na tela de usuários ou com ' +
      '`npm run org:create -w @visitantes/api -- --resend-invite --gestor-email <e-mail>` (tarefa 21.5).',
  );
  return code;
}

/** Roda o CLI e devolve o código de saída. Não lança. */
export async function runCli(argv: readonly string[], io: CliIo, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let args: CliArgs;
  try {
    args = parseCliArgs(argv, env);
  } catch (error) {
    io.err(errorText(error));
    io.err('Use --help para ver o uso.');
    return EXIT_FAILED;
  }
  if (args.mode === 'help') {
    io.out(USAGE);
    return EXIT_OK;
  }

  let loaded: LoadedV1Export;
  let mapped: MappedData;
  let targets: Map<string, string>;
  try {
    loaded = await readV1Export(args.file, args.sha256);
    mapped = mapV1(loaded.data, { now: new Date(io.now()) });
    targets = resolveTargetOrgs(args.targetOrgs, mapped);
  } catch (error) {
    io.err(exportErrorText(error));
    io.err('Nada foi gravado.');
    return EXIT_FAILED;
  }
  printExport(io, loaded);

  let conn: CliConnection;
  try {
    conn = await io.connect();
  } catch (error) {
    io.err(errorText(error));
    io.err('Nada foi gravado. Confira DSQL_ENDPOINT e as credenciais (AWS_PROFILE=pastoreio; aws sso login --profile pastoreio).');
    return EXIT_FAILED;
  }
  try {
    return await execute(args, loaded, mapped, targets, conn, io);
  } catch (error) {
    io.err(errorText(error));
    io.err(
      args.mode === 'write'
        ? 'Nada foi gravado, a menos que a conexão tenha caído durante um COMMIT. Confira com --report-only antes de repetir.'
        : 'Nada foi gravado.',
    );
    return EXIT_FAILED;
  } finally {
    await conn.close().catch(() => {});
  }
}

/** Conexão admin no cluster de `DSQL_ENDPOINT`. */
async function connectToCluster(): Promise<CliConnection> {
  const target = dsqlTargetFromEnv();
  const client = await connectAdmin(target, 'visitantes-migrate-v1');
  return { db: singleConnectionDb(pgSqlClient(client)), close: () => client.end(), label: target.endpoint };
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2), {
    connect: connectToCluster,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    now: () => Date.now(),
  });
}
