import { PGlite } from '@electric-sql/pglite';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMigrations, migrate, parseMigration, toPostgres, type Migration } from './migrate';

// Cada teste sobe um PGlite novo e aplica o DDL inteiro: com a máquina carregada, passa de 20 s.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const DOMAIN_TABLES = [
  'organizations', 'users', 'auth_tokens', 'sessions', 'login_throttle', 'workflows', 'stages',
  'tags', 'visitors', 'visitor_tags', 'notes', 'visitor_events', 'imports',
];

describe('parseMigration', () => {
  it('tira comentários e o ; final e marca arquivos dsql-only', () => {
    const m = parseMigration('024_x.sql', '-- migrate:dsql-only\n-- nota\nAWS IAM GRANT a TO \'arn\';\n');
    expect(m.statement).toBe("AWS IAM GRANT a TO 'arn'");
    expect(m.dsqlOnly).toBe(true);
    expect(m.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('recusa mais de um comando, nome fora do padrão e índice sem ASYNC', () => {
    expect(() => parseMigration('001_a.sql', 'CREATE TABLE a (id int); CREATE TABLE b (id int);')).toThrow(/um comando/);
    expect(() => parseMigration('1_a.sql', 'CREATE TABLE a (id int)')).toThrow(/NNN_descricao/);
    expect(() => parseMigration('002_a.sql', '-- só comentário\n')).toThrow(/sem comando/);
    expect(() => parseMigration('003_i.sql', 'CREATE INDEX i ON a (id)')).toThrow(/ASYNC/);
  });

  it('toPostgres troca CREATE INDEX ASYNC por CREATE INDEX', () => {
    expect(toPostgres('CREATE INDEX ASYNC IF NOT EXISTS i ON t (c)')).toBe('CREATE INDEX IF NOT EXISTS i ON t (c)');
    expect(toPostgres('CREATE UNIQUE INDEX async i ON t (c)')).toBe('CREATE UNIQUE INDEX i ON t (c)');
  });
});

describe('arquivos de db/migrations', () => {
  it('seguem as regras do DSQL: um comando por arquivo e índices ASYNC', async () => {
    const migrations = await loadMigrations();
    expect(migrations.length).toBeGreaterThan(0);
    expect(migrations.map((m) => m.filename)).toEqual(migrations.map((m) => m.filename).sort());
    for (const m of migrations) {
      if (/^CREATE\s+INDEX/i.test(m.statement)) expect(m.statement).toMatch(/^CREATE INDEX ASYNC IF NOT EXISTS /);
      if (/^CREATE\s+TABLE/i.test(m.statement)) expect(m.statement).toMatch(/^CREATE TABLE IF NOT EXISTS /);
    }
  });
});

describe('migrate no PGlite (dialeto postgres)', () => {
  let db: PGlite;
  let migrations: Migration[];

  beforeEach(async () => {
    db = new PGlite();
    migrations = await loadMigrations();
  });
  afterEach(async () => {
    await db.close();
  });

  it('cria todas as tabelas e índices, pula os arquivos dsql-only e registra o resto', async () => {
    const result = await migrate(db, { dialect: 'postgres', migrations });

    const dsqlOnly = migrations.filter((m) => m.dsqlOnly).map((m) => m.filename);
    expect(dsqlOnly).toEqual(['024_app_user_iam_grant.sql']);
    expect(result.skipped).toEqual(dsqlOnly);
    expect(result.applied).toEqual(migrations.filter((m) => !m.dsqlOnly).map((m) => m.filename));

    const tables = await db.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
    );
    expect(tables.rows.map((r) => r.table_name).sort()).toEqual([...DOMAIN_TABLES, 'schema_migrations'].sort());

    const indexes = await db.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'idx_%'",
    );
    expect(indexes.rows).toHaveLength(9);

    const recorded = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM schema_migrations');
    expect(recorded.rows[0]?.n).toBe(result.applied.length);
  });

  it('é idempotente: a segunda execução não aplica nada', async () => {
    await migrate(db, { dialect: 'postgres', migrations });
    const again = await migrate(db, { dialect: 'postgres', migrations });
    expect(again.applied).toEqual([]);
    expect(again.alreadyApplied).toHaveLength(migrations.length - 1);
  });

  it('completa o registro se o DDL rodou mas o processo caiu antes de gravar em schema_migrations', async () => {
    await migrate(db, { dialect: 'postgres', migrations });
    const lost = ['009_visitors.sql', '010_idx_visitors_org_workflow.sql', '023_role_app_user.sql', '026_grant_app_user_tables.sql'];
    await db.query('DELETE FROM schema_migrations WHERE filename = ANY($1::text[])', [lost]);
    const again = await migrate(db, { dialect: 'postgres', migrations });
    expect(again.applied).toEqual(lost);
  });

  it('recusa uma migration aplicada cujo conteúdo mudou', async () => {
    await migrate(db, { dialect: 'postgres', migrations });
    const changed = migrations.map((m) =>
      m.filename === '005_login_throttle.sql' ? parseMigration(m.filename, `${m.source}\n-- mudou\n`) : m,
    );
    await expect(migrate(db, { dialect: 'postgres', migrations: changed })).rejects.toThrow(/outro conteúdo/);
  });

  it('dry-run não cria nada', async () => {
    const result = await migrate(db, { dialect: 'postgres', migrations, dryRun: true });
    expect(result.pending).toHaveLength(migrations.length - 1);
    const { rows } = await db.query<{ present: boolean }>(
      "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present",
    );
    expect(rows[0]?.present).toBe(false);
  });

  it('o app_user recebe DML nas tabelas de domínio, só leitura em organizations e nada em schema_migrations', async () => {
    await migrate(db, { dialect: 'postgres', migrations });
    const priv = async (table: string, p: string) =>
      (await db.query<{ ok: boolean }>('SELECT has_table_privilege($1, $2, $3) AS ok', ['app_user', table, p])).rows[0]?.ok;
    for (const t of DOMAIN_TABLES.filter((t) => t !== 'organizations')) {
      for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect(await priv(t, p), `${t} ${p}`).toBe(true);
    }
    expect(await priv('organizations', 'SELECT')).toBe(true);
    expect(await priv('organizations', 'INSERT')).toBe(false);
    expect(await priv('schema_migrations', 'SELECT')).toBe(false);
  });
});

// O CI (tarefa 20.1) roda `npm run db:migrate`, que é `node src/db/migrate.ts`. Este teste roda o
// mesmo comando, sem tocar na AWS: sem DSQL_ENDPOINT o script tem de falhar com código diferente de 0.
// Se o Node do CI não executar o main (sem remoção de tipos ou sem import.meta.main), o script sairia
// com 0 sem aplicar nada, e é este teste que acusa.
describe('CLI', () => {
  it('sem DSQL_ENDPOINT sai com código 1 e diz o que falta', async () => {
    const run = promisify(execFile)(process.execPath, [join(import.meta.dirname, 'migrate.ts')], {
      env: { ...process.env, DSQL_ENDPOINT: '' },
      timeout: 30_000,
    });
    await expect(run).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('DSQL_ENDPOINT') });
  });
});
