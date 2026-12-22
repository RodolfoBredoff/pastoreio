// CLI do Operador_Plataforma: apaga todas as linhas de uma Organização de teste, como a criada pelo
// smoke test do ambiente publicado (tarefa 20.3). Complementa cli/create-org.ts.
//
// Uso, a partir de visitantes/:
//
//   AWS_PROFILE=pastoreio DSQL_ENDPOINT="$(terraform -chdir=infra output -raw dsql_endpoint)" \
//     npm run org:cleanup -w @visitantes/api -- --org <uuid> --confirm-name "__smoke__<id>" [--dry-run]
//
// Trava de segurança, antes de qualquer gravação:
//   - `--confirm-name` precisa começar com `__smoke__` (SMOKE_ORG_PREFIX);
//   - a Organização `--org` precisa existir e ter exatamente esse nome no banco.
// Qualquer outra Organização (de verdade) é recusada sem apagar nada. A mensagem de recusa não mostra
// o nome gravado, para não expor dados de outra Organização.
//
// Escopo: só as linhas com `organization_id = --org` (e a própria Organização), os tokens e sessões
// dos usuários dela e as linhas de `login_throttle` com o `email_key` desses usuários. As chaves são
// lidas no começo, porque `login_throttle` não tem `organization_id` e os usuários são apagados antes
// da Organização.
//
// Ordem (as chaves estrangeiras não têm ON DELETE CASCADE): visitor_tags, notes, visitor_events,
// visitors, imports, stages, workflows, tags, auth_tokens, sessions, login_throttle, users e
// organizations. Cada tabela é apagada em lotes de até 1.000 linhas por comando (bem abaixo do limite
// de 3.000 linhas por transação do DSQL), repetindo o comando em conflito otimista (SQLSTATE 40001).
// No fim, conta de novo e só sai com 0 se tudo ficou zerado. Rodar de novo depois de uma falha no meio
// continua de onde parou; depois de tudo apagado, a Organização não existe mais e o comando sai com 1.
//
// `--dry-run`: confere a trava e mostra as contagens, sem apagar nada.
//
// Saída: só contagens por tabela, o id e o nome da Organização de teste. Nenhum dado pessoal.
//
// Códigos de saída: 0 tudo apagado (ou --help, ou --dry-run aceito); 1 recusado, não encontrado,
// erro ou sobra depois da limpeza.
//
// Testes: cli/cleanup-org.test.ts (PGlite; nada chama a AWS).
import { parseArgs } from 'node:util';
import type pg from 'pg';
import { connectAdmin, dsqlTargetFromEnv } from '../db/admin-connection.ts';
import type { QueryResult, Row, SqlClient } from '../db/client.ts';

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;

/** Prefixo obrigatório do nome das Organizações que este comando aceita apagar. */
export const SMOKE_ORG_PREFIX = '__smoke__';

/** Linhas por comando DELETE. */
export const DEFAULT_BATCH_SIZE = 1000;

/** Tabelas de domínio, na ordem em que são apagadas (filhas antes das mães). */
export const ORG_TABLES = [
  'visitor_tags',
  'notes',
  'visitor_events',
  'visitors',
  'imports',
  'stages',
  'workflows',
  'tags',
  'auth_tokens',
  'sessions',
  'login_throttle',
  'users',
  'organizations',
] as const;
export type OrgTable = (typeof ORG_TABLES)[number];
export type OrgCounts = Record<OrgTable, number>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Recusa ou erro do Operador. A mensagem já é a da tela. */
export class CleanupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CleanupError';
  }
}

/**
 * Filtro de cada tabela para a Organização `$1`. `$2` é a lista de `email_key` lida no começo, para
 * achar as linhas de `login_throttle` mesmo depois de os usuários terem sido apagados.
 */
function scopeFilter(table: OrgTable): { keys: string; where: string } {
  switch (table) {
    case 'organizations':
      return { keys: 'id', where: 'id = $1' };
    case 'visitor_tags':
      return { keys: 'visitor_id, tag_id', where: 'organization_id = $1' };
    case 'auth_tokens':
    case 'sessions':
      return { keys: 'id', where: 'user_id IN (SELECT id FROM users WHERE organization_id = $1)' };
    case 'login_throttle':
      return {
        keys: 'email_key',
        where: 'email_key IN (SELECT email_key FROM users WHERE organization_id = $1) OR email_key = ANY($2::text[])',
      };
    default:
      return { keys: 'id', where: 'organization_id = $1' };
  }
}

function paramsFor(table: OrgTable, orgId: string, emailKeys: readonly string[]): unknown[] {
  return table === 'login_throttle' ? [orgId, [...emailKeys]] : [orgId];
}

/**
 * Linhas de cada tabela que pertencem à Organização. Só contagens: nenhuma linha sai do banco.
 * `emailKeys` acrescenta chaves de `login_throttle` além das dos usuários atuais da Organização.
 */
export async function countOrgRows(sql: SqlClient, orgId: string, emailKeys: readonly string[] = []): Promise<OrgCounts> {
  const counts = {} as OrgCounts;
  for (const table of ORG_TABLES) {
    const { where } = scopeFilter(table);
    const result = await sql.query<{ n: number | string }>(
      `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`,
      paramsFor(table, orgId, emailKeys),
    );
    counts[table] = Number(result.rows[0]?.n ?? 0);
  }
  return counts;
}

function sqlState(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Repete um comando avulso (transação implícita) em conflito otimista do DSQL. */
async function withConflictRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (error) {
      if (sqlState(error) !== '40001' || i >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 + Math.random() * 180));
    }
  }
}

async function deleteInBatches(
  sql: SqlClient,
  table: OrgTable,
  orgId: string,
  emailKeys: readonly string[],
  batchSize: number,
): Promise<number> {
  const { keys, where } = scopeFilter(table);
  const params = [...paramsFor(table, orgId, emailKeys), batchSize];
  const limit = `$${params.length}`;
  const text = `DELETE FROM ${table} WHERE (${keys}) IN (SELECT ${keys} FROM ${table} WHERE ${where} LIMIT ${limit})`;
  let total = 0;
  for (;;) {
    const result = await withConflictRetry(() => sql.query(text, params));
    const n = result.rowCount ?? 0;
    total += n;
    if (n === 0) return total;
  }
}

export type CleanupInput = {
  orgId: string;
  confirmName: string;
  dryRun?: boolean;
  /** Padrão `DEFAULT_BATCH_SIZE`. */
  batchSize?: number;
};

export type CleanupResult = {
  organization: { id: string; name: string };
  dryRun: boolean;
  before: OrgCounts;
  /** Vazio no dry-run. */
  deleted: Partial<OrgCounts>;
  /** Igual a `before` no dry-run. */
  after: OrgCounts;
};

/** Confere os argumentos sem tocar no banco. Lança `CleanupError`. */
export function validateCleanupInput(input: { orgId?: string; confirmName?: string }): { orgId: string; confirmName: string } {
  const orgId = input.orgId?.trim() ?? '';
  if (!UUID.test(orgId)) throw new CleanupError('--org: informe o id (uuid) da Organização de teste.');
  const confirmName = input.confirmName ?? '';
  if (!confirmName.startsWith(SMOKE_ORG_PREFIX) || confirmName.length === SMOKE_ORG_PREFIX.length) {
    throw new CleanupError(
      `--confirm-name: informe o nome exato da Organização de teste, que começa com "${SMOKE_ORG_PREFIX}". ` +
        'Este comando não apaga Organizações de verdade.',
    );
  }
  return { orgId: orgId.toLowerCase(), confirmName };
}

/**
 * Apaga todas as linhas da Organização de teste, depois de conferir que o nome gravado é exatamente
 * `confirmName` (que começa com `SMOKE_ORG_PREFIX`). `sql` precisa entrar como `admin` (o `app_user`
 * não apaga em `organizations`). Lança `CleanupError` sem apagar nada se a trava recusar.
 */
export async function cleanupOrganization(sql: SqlClient, raw: CleanupInput): Promise<CleanupResult> {
  const { orgId, confirmName } = validateCleanupInput(raw);
  const batchSize = raw.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 2900) {
    throw new CleanupError('batchSize: use um inteiro de 1 a 2.900.');
  }

  const org = await sql.query<{ name: string }>('SELECT name FROM organizations WHERE id = $1', [orgId]);
  const storedName = org.rows[0]?.name;
  if (storedName === undefined) throw new CleanupError(`Organização ${orgId} não encontrada. Nada foi apagado.`);
  if (storedName !== confirmName || !storedName.startsWith(SMOKE_ORG_PREFIX)) {
    throw new CleanupError(
      `O nome gravado da Organização ${orgId} não é "${confirmName}". Nada foi apagado ` +
        `(este comando só apaga Organizações de teste com nome começando por "${SMOKE_ORG_PREFIX}").`,
    );
  }

  const keys = await sql.query<{ email_key: string }>('SELECT email_key FROM users WHERE organization_id = $1', [orgId]);
  const emailKeys = keys.rows.map((r) => r.email_key);
  const before = await countOrgRows(sql, orgId, emailKeys);
  const organization = { id: orgId, name: storedName };
  if (raw.dryRun === true) return { organization, dryRun: true, before, deleted: {}, after: before };

  const deleted: Partial<OrgCounts> = {};
  for (const table of ORG_TABLES) {
    deleted[table] = await deleteInBatches(sql, table, orgId, emailKeys, batchSize);
  }
  const after = await countOrgRows(sql, orgId, emailKeys);
  return { organization, dryRun: false, before, deleted, after };
}

export function leftovers(counts: OrgCounts): OrgTable[] {
  return ORG_TABLES.filter((table) => counts[table] !== 0);
}

// ---------------------------------------------------------------------------
// Linha de comando
// ---------------------------------------------------------------------------

export const USAGE = `Apaga todas as linhas de uma Organização de teste (nome começando por "${SMOKE_ORG_PREFIX}").

Uso, a partir de visitantes/:
  npm run org:cleanup -w @visitantes/api -- --org <uuid> --confirm-name "${SMOKE_ORG_PREFIX}<id>" [--dry-run]

Opções:
  --org <uuid>            Id da Organização de teste
  --confirm-name <texto>  Nome exato da Organização, como gravado; precisa começar com "${SMOKE_ORG_PREFIX}"
  --dry-run               Confere a trava e mostra as contagens, sem apagar nada
  -h, --help              Mostra esta ajuda

Ambiente: DSQL_ENDPOINT e credenciais da AWS com dsql:DbConnectAdmin (AWS_PROFILE=pastoreio).
Saída: 0 tudo apagado (ou dry-run aceito); 1 recusado, erro ou sobra.`;

const OPTIONS = {
  org: { type: 'string' },
  'confirm-name': { type: 'string' },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

export type CleanupCliArgs =
  | { mode: 'help' }
  | { mode: 'run'; orgId: string; confirmName: string; dryRun: boolean };

/** Lê e valida os argumentos, sem tocar no banco. Lança `CleanupError`. */
export function parseCleanupArgs(argv: readonly string[]): CleanupCliArgs {
  let values: { org?: string; 'confirm-name'?: string; 'dry-run'?: boolean; help?: boolean };
  try {
    values = parseArgs({ args: [...argv], options: OPTIONS, strict: true, allowPositionals: false }).values;
  } catch (error) {
    throw new CleanupError(`Argumentos inválidos (${error instanceof Error ? error.message : String(error)}).`);
  }
  if (values.help === true) return { mode: 'help' };
  const { orgId, confirmName } = validateCleanupInput({ orgId: values.org, confirmName: values['confirm-name'] });
  return { mode: 'run', orgId, confirmName, dryRun: values['dry-run'] === true };
}

/** Conexão admin já aberta. `label` aparece na saída (o endpoint do cluster). */
export type CleanupConnection = { sql: SqlClient; close: () => Promise<void>; label: string };

export type CleanupIo = {
  /** Chamado só depois de validar os argumentos. */
  connect: () => Promise<CleanupConnection>;
  out: (line: string) => void;
  err: (line: string) => void;
};

function errorText(error: unknown): string {
  if (error instanceof CleanupError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  const code = sqlState(error);
  return code !== undefined && /^[0-9A-Z]{5}$/.test(code) ? `${message} (SQLSTATE ${code})` : message;
}

function countsTable(result: CleanupResult): string[] {
  const width = Math.max(...ORG_TABLES.map((t) => t.length));
  const header = result.dryRun ? `${'tabela'.padEnd(width)}  linhas` : `${'tabela'.padEnd(width)}  antes  apagadas  depois`;
  const rows = ORG_TABLES.map((table) =>
    result.dryRun
      ? `${table.padEnd(width)}  ${String(result.before[table]).padStart(6)}`
      : `${table.padEnd(width)}  ${String(result.before[table]).padStart(5)}  ${String(result.deleted[table] ?? 0).padStart(8)}  ${String(result.after[table]).padStart(6)}`,
  );
  return [header, ...rows];
}

/** Roda o CLI e devolve o código de saída. Não lança. */
export async function runCleanupCli(argv: readonly string[], io: CleanupIo): Promise<number> {
  let args: CleanupCliArgs;
  try {
    args = parseCleanupArgs(argv);
  } catch (error) {
    io.err(errorText(error));
    io.err('Use --help para ver o uso.');
    return EXIT_FAILED;
  }
  if (args.mode === 'help') {
    io.out(USAGE);
    return EXIT_OK;
  }

  let conn: CleanupConnection;
  try {
    conn = await io.connect();
  } catch (error) {
    io.err(errorText(error));
    io.err('Nada foi apagado. Confira DSQL_ENDPOINT e as credenciais (AWS_PROFILE=pastoreio; aws sso login --profile pastoreio).');
    return EXIT_FAILED;
  }
  try {
    const result = await cleanupOrganization(conn.sql, args);
    const what = `"${result.organization.name}" (id ${result.organization.id}) em ${conn.label}`;
    if (result.dryRun) {
      io.out(`Dry-run: nada foi apagado. Linhas da Organização de teste ${what}:`);
      for (const line of countsTable(result)) io.out(line);
      return EXIT_OK;
    }
    for (const line of countsTable(result)) io.out(line);
    const left = leftovers(result.after);
    if (left.length > 0) {
      io.err(`Sobraram linhas em: ${left.join(', ')}. Rode o comando de novo.`);
      return EXIT_FAILED;
    }
    io.out(`Organização de teste ${what} apagada: nenhuma linha sobrou nas ${ORG_TABLES.length} tabelas.`);
    return EXIT_OK;
  } catch (error) {
    io.err(errorText(error));
    if (!(error instanceof CleanupError)) io.err('A limpeza parou no meio. Rode o comando de novo para continuar.');
    return EXIT_FAILED;
  } finally {
    await conn.close().catch(() => {});
  }
}

function pgSqlClient(client: pg.Client): SqlClient {
  return {
    async query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
      const result = await client.query<R>(text, params);
      return { rows: result.rows, rowCount: result.rowCount };
    },
  };
}

async function connectToCluster(): Promise<CleanupConnection> {
  const target = dsqlTargetFromEnv();
  const client = await connectAdmin(target, 'visitantes-cleanup-org');
  return { sql: pgSqlClient(client), close: () => client.end(), label: target.endpoint };
}

if (import.meta.main) {
  process.exitCode = await runCleanupCli(process.argv.slice(2), {
    connect: connectToCluster,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
}
