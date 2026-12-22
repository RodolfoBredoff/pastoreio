// Runner das migrations do Sistema_Visitantes.
//
// Regras dos arquivos em db/migrations:
// - nome `NNN_descricao.sql`, aplicados em ordem crescente;
// - exatamente um comando SQL por arquivo, porque o Aurora DSQL aceita um DDL por transação
//   e não mistura DDL com DML na mesma transação;
// - comentários só em linhas inteiras começando com `--`;
// - índices com `CREATE INDEX ASYNC IF NOT EXISTS <nome>`; no dialeto `postgres` (PGlite nos testes)
//   o `ASYNC` é retirado;
// - a linha `-- migrate:dsql-only` marca arquivos que só existem no DSQL (por exemplo, AWS IAM GRANT)
//   e que o dialeto `postgres` pula;
// - um arquivo aplicado não muda mais: o checksum é conferido em toda execução.
//
// Cada arquivo roda na sua própria transação e o registro em schema_migrations vai em outra, logo
// depois. Por isso tabelas e índices usam IF NOT EXISTS: se o processo cair entre as duas, rodar de
// novo completa o registro sem erro. `CREATE ROLE` e `AWS IAM GRANT` não têm IF NOT EXISTS; para
// eles o runner consulta o catálogo antes e, se o objeto já existe, só grava o registro. GRANT
// comum já pode ser repetido. Um índice cujo job ainda está rodando é esperado antes do registro.
//
// Uso local, a partir de visitantes/:
//   DSQL_ENDPOINT=<host> AWS_PROFILE=pastoreio npm run db:migrate -w @visitantes/api [-- --dry-run]
//
// Uso no CI (tarefa 20.1), só no push para o main e antes de atualizar a Lambda:
//   - passo `npm run db:migrate -w @visitantes/api` em visitantes/, com DSQL_ENDPOINT vindo de uma
//     variável do repositório (o valor de `terraform output -raw dsql_endpoint`, que não é segredo);
//   - credenciais de uma role com `dsql:DbConnectAdmin` no cluster; a role de deploy da 2.4 não tem
//     essa ação (ver visitantes/infra/README.md);
//   - Node 24: o script roda com a remoção de tipos do Node e `import.meta.main`. O teste "CLI" de
//     migrate.test.ts falha no `npm test` se o Node não executar o main;
//   - não pergunta nada, sai com código 1 em qualquer falha e pula o que já está em
//     schema_migrations, então pode rodar em todo push;
//   - o workflow precisa de `concurrency` (dois deploys não aplicam ao mesmo tempo) e de
//     `timeout-minutes` no passo (a espera por um CREATE INDEX ASYNC pode demorar);
//   - as migrations rodam com o código antigo ainda no ar, então precisam ser compatíveis com ele
//     (acrescentar colunas e tabelas, não renomear nem apagar no mesmo deploy).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** O mínimo que o runner usa de uma conexão. `pg.Client` e `PGlite` atendem. */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

/** `dsql`: cluster real. `postgres`: Postgres comum ou PGlite, sem `ASYNC` e sem arquivos `dsql-only`. */
export type Dialect = 'dsql' | 'postgres';

export type Migration = {
  filename: string;
  /** Conteúdo do arquivo, usado no checksum */
  source: string;
  /** O comando, sem comentários e sem o `;` final */
  statement: string;
  checksum: string;
  dsqlOnly: boolean;
};

export type MigrateOptions = {
  dialect: Dialect;
  /** Padrão: os arquivos de db/migrations */
  migrations?: readonly Migration[];
  /** Só lista o que seria aplicado */
  dryRun?: boolean;
  log?: (line: string) => void;
};

export type MigrateResult = {
  applied: string[];
  alreadyApplied: string[];
  /** Arquivos `dsql-only` pulados no dialeto `postgres` */
  skipped: string[];
  /** Preenchido só no dry-run */
  pending: string[];
};

export const MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');

const FILENAME = /^\d{3}_[a-z0-9_]+\.sql$/;
const DSQL_ONLY = /^--\s*migrate:dsql-only\s*$/m;
const ASYNC_INDEX = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+ASYNC\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\s+ON\s/i;
const CREATE_ROLE = /^CREATE\s+ROLE\s+([a-z_][a-z0-9_]*)\b/i;
const IAM_GRANT = /^AWS\s+IAM\s+GRANT\s+([a-z_][a-z0-9_]*)\s+TO\s+'([^']+)'$/i;
/** Status de sys.jobs em que o job já acabou */
const FINISHED_JOB = ['completed', 'failed', 'cancelled'];

export const SCHEMA_MIGRATIONS_DDL =
  'CREATE TABLE IF NOT EXISTS schema_migrations (filename varchar(200) PRIMARY KEY, ' +
  'checksum char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())';

/** Valida o arquivo e extrai o comando. Lança erro com o nome do arquivo se algo estiver fora da regra. */
export function parseMigration(filename: string, source: string): Migration {
  if (!FILENAME.test(filename)) {
    throw new Error(`${filename}: o nome precisa seguir NNN_descricao.sql (minúsculas, dígitos e _)`);
  }
  const statement = source
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .trim()
    .replace(/;\s*$/, '')
    .trim();
  if (statement === '') throw new Error(`${filename}: arquivo sem comando SQL`);
  if (statement.includes(';')) {
    throw new Error(`${filename}: só pode ter um comando SQL (o DSQL roda um DDL por transação)`);
  }
  if (/^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(statement) && !ASYNC_INDEX.test(statement)) {
    throw new Error(`${filename}: use CREATE INDEX ASYNC IF NOT EXISTS <nome> ON ... (o DSQL só cria índice assim)`);
  }
  return {
    filename,
    source,
    statement,
    checksum: createHash('sha256').update(source).digest('hex'),
    dsqlOnly: DSQL_ONLY.test(source),
  };
}

/** Lê e valida os arquivos `.sql` da pasta, em ordem. Prefixos numéricos repetidos são erro. */
export async function loadMigrations(dir: string = MIGRATIONS_DIR): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const migrations: Migration[] = [];
  const prefixes = new Set<string>();
  for (const filename of files) {
    const prefix = filename.slice(0, 3);
    if (prefixes.has(prefix)) throw new Error(`${filename}: prefixo ${prefix} repetido`);
    prefixes.add(prefix);
    migrations.push(parseMigration(filename, await readFile(join(dir, filename), 'utf8')));
  }
  return migrations;
}

/** Comando para Postgres comum (PGlite): `CREATE INDEX ASYNC` vira `CREATE INDEX`. */
export function toPostgres(statement: string): string {
  return statement.replace(/\bINDEX\s+ASYNC\b/gi, 'INDEX');
}

/** Aplica as migrations pendentes, uma por transação, e registra cada uma em schema_migrations. */
export async function migrate(db: Queryable, options: MigrateOptions): Promise<MigrateResult> {
  const log = options.log ?? (() => {});
  const migrations = options.migrations ?? (await loadMigrations());
  const result: MigrateResult = { applied: [], alreadyApplied: [], skipped: [], pending: [] };

  const recorded = await readRecorded(db, options.dryRun === true);
  const known = new Set(migrations.map((m) => m.filename));
  for (const filename of recorded.keys()) {
    if (!known.has(filename)) log(`aviso: ${filename} está em schema_migrations mas não existe na pasta`);
  }

  for (const m of migrations) {
    const checksum = recorded.get(m.filename);
    if (checksum !== undefined) {
      if (checksum !== m.checksum) {
        throw new Error(
          `${m.filename} já foi aplicada com outro conteúdo. Não altere migrations aplicadas; crie um arquivo novo.`,
        );
      }
      result.alreadyApplied.push(m.filename);
      continue;
    }
    if (m.dsqlOnly && options.dialect !== 'dsql') {
      result.skipped.push(m.filename);
      continue;
    }
    if (options.dryRun) {
      result.pending.push(m.filename);
      log(`pendente ${m.filename}`);
      continue;
    }
    const started = Date.now();
    await applyOne(db, m, options.dialect);
    await db.query('INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)', [m.filename, m.checksum]);
    result.applied.push(m.filename);
    log(`aplicada ${m.filename} (${Date.now() - started} ms)`);
  }
  return result;
}

async function readRecorded(db: Queryable, dryRun: boolean): Promise<Map<string, string>> {
  const { rows } = await db.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present");
  if (rows[0]?.['present'] !== true) {
    if (dryRun) return new Map();
    await db.query(SCHEMA_MIGRATIONS_DDL);
  }
  const recorded = await db.query('SELECT filename, checksum FROM schema_migrations');
  return new Map(recorded.rows.map((r) => [String(r['filename']), String(r['checksum'])]));
}

/**
 * Diz se o objeto de um comando sem IF NOT EXISTS já existe (o DDL rodou, mas o registro não foi
 * gravado). Só olha `CREATE ROLE` e `AWS IAM GRANT`; o resto é idempotente ou falha de verdade.
 */
async function alreadyInCatalog(db: Queryable, statement: string, dialect: Dialect): Promise<boolean> {
  const role = CREATE_ROLE.exec(statement)?.[1];
  if (role !== undefined) {
    const { rows } = await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    return rows.length > 0;
  }
  const grant = IAM_GRANT.exec(statement);
  if (grant !== null && dialect === 'dsql') {
    const { rows } = await db.query('SELECT 1 FROM sys.iam_pg_role_mappings WHERE pg_role_name = $1 AND arn = $2', [
      grant[1],
      grant[2],
    ]);
    return rows.length > 0;
  }
  return false;
}

async function applyOne(db: Queryable, m: Migration, dialect: Dialect): Promise<void> {
  if (await alreadyInCatalog(db, m.statement, dialect)) return;
  if (dialect === 'postgres') {
    await db.query(toPostgres(m.statement));
    return;
  }
  const { rows } = await db.query(m.statement);
  const index = ASYNC_INDEX.exec(m.statement)?.[1];
  if (index === undefined) return;

  // CREATE INDEX ASYNC devolve job_id. Com IF NOT EXISTS e índice já criado, não devolve nada; nesse
  // caso o job pode ainda estar rodando (o processo caiu durante a espera) e é procurado em sys.jobs.
  let jobId = rows[0]?.['job_id'];
  if (typeof jobId !== 'string') {
    const running = await db.query(
      'SELECT job_id FROM sys.jobs WHERE object_name = $1 AND NOT (status = ANY($2::text[])) ORDER BY start_time DESC LIMIT 1',
      [`public.${index}`, FINISHED_JOB],
    );
    jobId = running.rows[0]?.['job_id'];
  }
  if (typeof jobId === 'string') {
    // No DSQL é um procedimento (CALL, não SELECT), com o resultado no parâmetro INOUT `succeeded`.
    const wait = await db.query('CALL sys.wait_for_job($1::text)', [jobId]);
    if (wait.rows[0]?.['succeeded'] !== true) {
      const job = await db.query('SELECT status, details FROM sys.jobs WHERE job_id = $1', [jobId]);
      throw new Error(
        `${m.filename}: o job ${jobId} do índice ${index} não terminou (${JSON.stringify(job.rows[0] ?? {})})`,
      );
    }
  }
  const valid = await db.query(
    `SELECT i.indisvalid AS valid FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = $1`,
    [index],
  );
  if (valid.rows[0]?.['valid'] !== true) {
    throw new Error(`${m.filename}: o índice ${index} está INVALID. Rode DROP INDEX ${index} e aplique de novo.`);
  }
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const { connectAdmin, dsqlTargetFromEnv } = await import('./admin-connection.ts');
  const target = dsqlTargetFromEnv();
  const client = await connectAdmin(target, 'visitantes-migrate');
  try {
    const result = await migrate(client, { dialect: 'dsql', dryRun, log: (line) => console.log(line) });
    console.log(
      dryRun
        ? `dry-run em ${target.endpoint}: ${result.pending.length} pendente(s), ${result.alreadyApplied.length} já aplicada(s)`
        : `${target.endpoint}: ${result.applied.length} aplicada(s), ${result.alreadyApplied.length} já aplicada(s)`,
    );
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const code = (error as { code?: unknown }).code;
    console.error(error instanceof Error ? error.message : error, typeof code === 'string' ? `(SQLSTATE ${code})` : '');
    process.exitCode = 1;
  });
}
