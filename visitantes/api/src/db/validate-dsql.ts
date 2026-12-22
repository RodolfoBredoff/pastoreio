// Validação do DDL no cluster real do Aurora DSQL (tarefa 2.2). Pode ser repetida a qualquer momento.
//
// Confere: objetos do schema, UNIQUE compostas, chaves estrangeiras, CHECK, jsonb, conflito otimista
// entre duas transações, lotes perto do limite de 3.000 linhas por transação e os privilégios do app_user.
//
// Só grava dados marcados: Organizações cujo nome começa com __validacao_dsql__, e-mails
// validacao-dsql+...@example.invalid e token_hash começando com validacao-dsql-. Tudo é apagado no
// final, mesmo se uma verificação falhar, e sobras de execuções interrompidas também são limpas.
//
// Uso: DSQL_ENDPOINT=<host> AWS_PROFILE=pastoreio node src/db/validate-dsql.ts
import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { connectAdmin, dsqlTargetFromEnv, type DsqlTarget } from './admin-connection.ts';

const ORG_MARK = '__validacao_dsql__';
const EMAIL_MARK = 'validacao-dsql+';
const TOKEN_MARK = 'validacao-dsql-';
const APP_USER_PROBE_TABLE = 'zz_validacao_dsql_app_user';
const TX_ROW_LIMIT = 3000;
const BATCH_ROWS = 2900;

const DOMAIN_TABLES = [
  'organizations', 'users', 'auth_tokens', 'sessions', 'login_throttle', 'workflows', 'stages',
  'tags', 'visitors', 'visitor_tags', 'notes', 'visitor_events', 'imports',
] as const;
const INDEXES = [
  'idx_visitors_org_workflow', 'idx_visitors_org_responsible', 'idx_visitors_workflow_phone', 'idx_visitors_import',
  'idx_visitor_tags_tag', 'idx_notes_visitor', 'idx_notes_org_contact', 'idx_events_visitor', 'idx_events_org_type_date',
];
const FOREIGN_KEYS = [
  'users(organization_id)->organizations', 'auth_tokens(user_id)->users', 'sessions(user_id)->users',
  'workflows(organization_id)->organizations', 'stages(workflow_id)->workflows', 'tags(organization_id)->organizations',
  'visitors(workflow_id)->workflows', 'visitors(stage_id)->stages',
];
const COMPOSITE_UNIQUES = [
  'workflows: UNIQUE (organization_id, name_key, unique_slot)',
  'stages: UNIQUE (workflow_id, name_key)',
  'tags: UNIQUE (organization_id, name_key)',
];

type Row = Record<string, unknown>;
type Result = { name: string; ok: boolean; detail: string; informational: boolean };
const results: Result[] = [];

function sqlState(error: unknown): string | undefined {
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function describeError(error: unknown): string {
  const code = sqlState(error);
  const message = error instanceof Error ? error.message : String(error);
  return code ? `[${code}] ${message}` : message;
}

function report(name: string, ok: boolean, detail: string, informational = false): void {
  results.push({ name, ok, detail, informational });
  console.log(`${ok ? 'OK   ' : informational ? 'INFO ' : 'FALHA'} ${name}: ${detail}`);
}

async function check(name: string, fn: () => Promise<string>, informational = false): Promise<void> {
  try {
    report(name, true, await fn(), informational);
  } catch (error) {
    report(name, false, describeError(error), informational);
  }
}

/** Repete em conflito otimista (40001, inclusive OC001 logo depois de DDL), como o withTx da API. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (error) {
      if (sqlState(error) !== '40001' || i >= attempts) throw error;
      await new Promise((r) => setTimeout(r, 20 + Math.random() * 180));
    }
  }
}

/** Roda o comando esperando um dos SQLSTATE. Comando aceito é falha da verificação. */
async function expectError(db: pg.Client, sql: string, params: unknown[], codes: readonly string[]): Promise<string> {
  try {
    await db.query(sql, params);
  } catch (error) {
    const code = sqlState(error);
    if (code !== undefined && codes.includes(code)) return `${code} (${(error as Error).message})`;
    throw error;
  }
  throw new Error(`o comando foi aceito; esperava SQLSTATE ${codes.join(' ou ')}`);
}

async function rollbackQuietly(db: pg.Client): Promise<void> {
  try {
    await db.query('ROLLBACK');
  } catch {
    // sem transação aberta ou conexão já encerrada
  }
}

async function one(db: pg.Client, sql: string, params: unknown[] = []): Promise<Row> {
  const { rows } = await withRetry(() => db.query<Row>(sql, params));
  const row = rows[0];
  if (row === undefined) throw new Error(`nenhuma linha: ${sql}`);
  return row;
}

async function insertId(db: pg.Client, sql: string, params: unknown[]): Promise<string> {
  return String((await one(db, `${sql} RETURNING id`, params))['id']);
}

function text(length: number): string {
  // base64url aleatório: não comprime, então mede o pior caso de bytes
  return randomBytes(length).toString('base64url').slice(0, length);
}

function phone13(): string {
  return `5511${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
}

/** INSERT de várias linhas com parâmetros. `fixed` vira $1..$n; cada linha usa os parâmetros seguintes. */
function multiRowInsert(head: string, fixed: unknown[], fixedSql: string, rows: unknown[][]): { sql: string; params: unknown[] } {
  const params = [...fixed];
  const tuples = rows.map((row) => {
    const own = row.map((value) => {
      params.push(value);
      return `$${params.length}`;
    });
    return `(${fixedSql}, ${own.join(', ')})`;
  });
  return { sql: `${head} VALUES ${tuples.join(', ')}`, params };
}

type Fixture = {
  orgA: string;
  orgB: string;
  userA: string;
  wfA: string;
  wfB: string;
  stageA0: string;
  stageA1: string;
  tagA: string;
  visitorA: string;
};

async function setup(db: pg.Client, runId: string, orgIds: string[]): Promise<Fixture> {
  const orgA = await insertId(db, 'INSERT INTO organizations (name) VALUES ($1)', [`${ORG_MARK} A ${runId}`]);
  orgIds.push(orgA);
  const orgB = await insertId(db, 'INSERT INTO organizations (name) VALUES ($1)', [`${ORG_MARK} B ${runId}`]);
  orgIds.push(orgB);
  const userA = await insertId(
    db,
    "INSERT INTO users (organization_id, name, email, email_key, role, status) VALUES ($1, 'Validação', $2, $2, 'gestor', 'active')",
    [orgA, `${EMAIL_MARK}${runId}-a@example.invalid`],
  );
  const wfA = await insertId(
    db,
    "INSERT INTO workflows (organization_id, name, name_key, created_by) VALUES ($1, 'Validação', 'validacao', $2)",
    [orgA, userA],
  );
  const wfB = await insertId(
    db,
    "INSERT INTO workflows (organization_id, name, name_key) VALUES ($1, 'Validação', 'validacao')",
    [orgB],
  );
  const stage = (wf: string, org: string, name: string, position: number) =>
    insertId(
      db,
      "INSERT INTO stages (organization_id, workflow_id, name, name_key, position, expected_days, kind) VALUES ($1, $2, $3, $4, $5, 7, 'open')",
      [org, wf, name, name.toLowerCase(), position],
    );
  const stageA0 = await stage(wfA, orgA, 'Primeira visita', 0);
  const stageA1 = await stage(wfA, orgA, 'Contato feito', 1);
  const tagA = await insertId(
    db,
    "INSERT INTO tags (organization_id, name, name_key, color) VALUES ($1, 'Jovens', 'jovens', 'blue')",
    [orgA],
  );
  const visitorA = await insertId(
    db,
    "INSERT INTO visitors (organization_id, workflow_id, stage_id, responsible_id, created_by, full_name, first_visit_date) VALUES ($1, $2, $3, $4, $4, 'Validação DSQL', '2026-12-21')",
    [orgA, wfA, stageA0, userA],
  );
  await withRetry(() =>
    db.query('INSERT INTO visitor_tags (visitor_id, tag_id, organization_id) VALUES ($1, $2, $3)', [visitorA, tagA, orgA]),
  );
  return { orgA, orgB, userA, wfA, wfB, stageA0, stageA1, tagA, visitorA };
}

async function checkSchema(db: pg.Client): Promise<void> {
  await check('Schema: tabelas', async () => {
    const { rows } = await db.query<Row>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
    const present = new Set(rows.map((r) => String(r['table_name'])));
    const missing = [...DOMAIN_TABLES, 'schema_migrations'].filter((t) => !present.has(t));
    if (missing.length > 0) throw new Error(`faltam: ${missing.join(', ')}`);
    return `${DOMAIN_TABLES.length} tabelas de domínio + schema_migrations`;
  });

  await check('Schema: índices ASYNC válidos', async () => {
    const { rows } = await db.query<Row>(
      `SELECT c.relname AS name, i.indisvalid AS valid FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
      [INDEXES],
    );
    const valid = new Set(rows.filter((r) => r['valid'] === true).map((r) => String(r['name'])));
    const bad = INDEXES.filter((i) => !valid.has(i));
    if (bad.length > 0) throw new Error(`ausentes ou INVALID: ${bad.join(', ')}`);
    return `${INDEXES.length} índices com indisvalid = true`;
  });

  await check('Schema: chaves estrangeiras no catálogo', async () => {
    const { rows } = await db.query<Row>(
      `SELECT c.conrelid::regclass::text AS tbl, c.confrelid::regclass::text AS ref, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'public' AND c.contype = 'f'`,
    );
    const found = new Set(
      rows.map((r) => {
        const column = /FOREIGN KEY \((\w+)\)/.exec(String(r['def']))?.[1];
        return `${String(r['tbl'])}(${column})->${String(r['ref'])}`;
      }),
    );
    const missing = FOREIGN_KEYS.filter((fk) => !found.has(fk));
    if (missing.length > 0) throw new Error(`faltam: ${missing.join(', ')} (achadas: ${[...found].join(', ')})`);
    return `${FOREIGN_KEYS.length} FKs (${FOREIGN_KEYS.join(', ')})`;
  });

  await check('Schema: UNIQUE compostas no catálogo', async () => {
    const { rows } = await db.query<Row>(
      `SELECT c.conrelid::regclass::text AS tbl, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'public' AND c.contype = 'u'`,
    );
    const found = new Set(rows.map((r) => `${String(r['tbl'])}: ${String(r['def'])}`));
    const missing = COMPOSITE_UNIQUES.filter((u) => !found.has(u));
    if (missing.length > 0) throw new Error(`faltam: ${missing.join('; ')}`);
    return COMPOSITE_UNIQUES.join('; ');
  });

  await check('Schema: colunas jsonb', async () => {
    const { rows } = await db.query<Row>(
      "SELECT table_name || '.' || column_name AS col FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'jsonb' ORDER BY 1",
    );
    const cols = rows.map((r) => String(r['col']));
    if (cols.join(',') !== 'imports.skipped,login_throttle.failures') throw new Error(`achadas: ${cols.join(', ')}`);
    return cols.join(', ');
  });

  await check('Schema: app_user e AWS IAM GRANT', async () => {
    const role = await db.query<Row>("SELECT rolcanlogin FROM pg_roles WHERE rolname = 'app_user'");
    if (role.rows[0]?.['rolcanlogin'] !== true) throw new Error('papel app_user ausente ou sem LOGIN');
    const map = await db.query<Row>("SELECT arn FROM sys.iam_pg_role_mappings WHERE pg_role_name = 'app_user'");
    const arns = map.rows.map((r) => String(r['arn']));
    if (arns.length === 0) throw new Error('app_user sem AWS IAM GRANT');
    const privs = await db.query<Row>(
      `SELECT t AS tbl, has_table_privilege('app_user', t, 'SELECT') AS s, has_table_privilege('app_user', t, 'INSERT') AS i,
              has_table_privilege('app_user', t, 'UPDATE') AS u, has_table_privilege('app_user', t, 'DELETE') AS d
         FROM unnest($1::text[]) AS t`,
      [[...DOMAIN_TABLES, 'schema_migrations']],
    );
    const wrong = privs.rows.filter((r) => {
      const all = r['s'] === true && r['i'] === true && r['u'] === true && r['d'] === true;
      const none = r['s'] === false && r['i'] === false && r['u'] === false && r['d'] === false;
      if (r['tbl'] === 'organizations') return !(r['s'] === true && r['i'] === false && r['u'] === false && r['d'] === false);
      if (r['tbl'] === 'schema_migrations') return !none;
      return !all;
    });
    if (wrong.length > 0) throw new Error(`privilégios inesperados: ${JSON.stringify(wrong)}`);
    return `LOGIN, ligado a ${arns.join(', ')}; DML em 12 tabelas, SELECT em organizations, nada em schema_migrations`;
  });
}

async function checkUniques(db: pg.Client, f: Fixture): Promise<void> {
  await check('UNIQUE workflows (organization_id, name_key, unique_slot)', async () => {
    const dup = await expectError(
      db,
      "INSERT INTO workflows (organization_id, name, name_key) VALUES ($1, 'VALIDAÇÃO', 'validacao')",
      [f.orgA],
      ['23505'],
    );
    const archivedId = randomUUID();
    await withRetry(() =>
      db.query(
        "INSERT INTO workflows (id, organization_id, name, name_key, unique_slot, archived_at) VALUES ($1, $2, 'Validação', 'validacao', $3, now())",
        [archivedId, f.orgA, archivedId],
      ),
    );
    return `ativo repetido recusado com ${dup}; mesmo nome arquivado (unique_slot = id) e em outra Organização aceitos`;
  });

  await check('UNIQUE stages (workflow_id, name_key)', async () => {
    const dup = await expectError(
      db,
      "INSERT INTO stages (organization_id, workflow_id, name, name_key, position, kind) VALUES ($1, $2, 'PRIMEIRA VISITA', 'primeira visita', 9, 'open')",
      [f.orgA, f.wfA],
      ['23505'],
    );
    await withRetry(() =>
      db.query(
        "INSERT INTO stages (organization_id, workflow_id, name, name_key, position, kind) VALUES ($1, $2, 'Primeira visita', 'primeira visita', 0, 'open')",
        [f.orgB, f.wfB],
      ),
    );
    return `repetida no mesmo workflow recusada com ${dup}; mesmo nome em outro workflow aceito`;
  });

  await check('UNIQUE tags (organization_id, name_key)', async () => {
    const dup = await expectError(
      db,
      "INSERT INTO tags (organization_id, name, name_key, color) VALUES ($1, 'JOVENS', 'jovens', 'red')",
      [f.orgA],
      ['23505'],
    );
    await withRetry(() =>
      db.query("INSERT INTO tags (organization_id, name, name_key, color) VALUES ($1, 'Jovens', 'jovens', 'red')", [f.orgB]),
    );
    return `repetida na Organização recusada com ${dup}; mesmo nome em outra Organização aceito`;
  });

  await check('PRIMARY KEY composta visitor_tags (visitor_id, tag_id)', async () =>
    `par repetido recusado com ${await expectError(
      db,
      'INSERT INTO visitor_tags (visitor_id, tag_id, organization_id) VALUES ($1, $2, $3)',
      [f.visitorA, f.tagA, f.orgA],
      ['23505'],
    )}`,
  );

  await check('UNIQUE users.email_key', async () =>
    `e-mail repetido recusado com ${await expectError(
      db,
      "INSERT INTO users (organization_id, name, email, email_key, role, status) SELECT organization_id, 'Outro', email, email_key, 'acolhedor', 'invited' FROM users WHERE id = $1",
      [f.userA],
      ['23505'],
    )}`,
  );

  await check('ON CONFLICT (legacy_id) DO NOTHING', async () => {
    const legacy = randomUUID();
    const sql = 'INSERT INTO workflows (organization_id, name, name_key, legacy_id) VALUES ($1, $2, $3, $4) ON CONFLICT (legacy_id) DO NOTHING';
    const first = await withRetry(() => db.query(sql, [f.orgB, 'Legado', 'legado', legacy]));
    const second = await withRetry(() => db.query(sql, [f.orgB, 'Legado 2', 'legado 2', legacy]));
    if (first.rowCount !== 1 || second.rowCount !== 0) throw new Error(`rowCount ${first.rowCount} e ${second.rowCount}`);
    return 'primeira inserção grava 1 linha, a repetida grava 0 (usado pela Ferramenta_Migração)';
  });
}

async function checkForeignKeys(db: pg.Client, runId: string, f: Fixture): Promise<void> {
  await check('FK users.organization_id', async () =>
    `organização inexistente recusada com ${await expectError(
      db,
      "INSERT INTO users (organization_id, name, email, email_key, role, status) VALUES ($1, 'X', $2, $2, 'gestor', 'invited')",
      [randomUUID(), `${EMAIL_MARK}${runId}-fk@example.invalid`],
      ['23503'],
    )}`,
  );
  await check('FK auth_tokens.user_id', async () =>
    `usuário inexistente recusado com ${await expectError(
      db,
      "INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at) VALUES ($1, 'invite', $2, now() + interval '7 days')",
      [randomUUID(), `${TOKEN_MARK}${randomBytes(32).toString('hex')}`.slice(0, 64)],
      ['23503'],
    )}`,
  );
  await check('FK visitors.stage_id e visitors.workflow_id', async () => {
    const stage = await expectError(
      db,
      "INSERT INTO visitors (organization_id, workflow_id, stage_id, full_name, first_visit_date) VALUES ($1, $2, $3, 'X', '2026-12-21')",
      [f.orgA, f.wfA, randomUUID()],
      ['23503'],
    );
    const workflow = await expectError(
      db,
      "INSERT INTO visitors (organization_id, workflow_id, stage_id, full_name, first_visit_date) VALUES ($1, $2, $3, 'X', '2026-12-21')",
      [f.orgA, randomUUID(), f.stageA0],
      ['23503'],
    );
    return `etapa inexistente: ${stage}; workflow inexistente: ${workflow}`;
  });
  await check('FK sem CASCADE: excluir etapa com visitante e organização com filhos', async () => {
    const stage = await expectError(db, 'DELETE FROM stages WHERE id = $1', [f.stageA0], ['23503']);
    const org = await expectError(db, 'DELETE FROM organizations WHERE id = $1', [f.orgA], ['23503']);
    return `etapa: ${stage}; organização: ${org}`;
  });
}

async function checkConstraintsAndJson(db: pg.Client, runId: string, f: Fixture): Promise<void> {
  await check('CHECK users.role e stages.expected_days', async () => {
    const role = await expectError(
      db,
      "INSERT INTO users (organization_id, name, email, email_key, role, status) VALUES ($1, 'X', $2, $2, 'admin', 'invited')",
      [f.orgA, `${EMAIL_MARK}${runId}-check@example.invalid`],
      ['23514'],
    );
    const days = await expectError(
      db,
      "INSERT INTO stages (organization_id, workflow_id, name, name_key, position, expected_days, kind) VALUES ($1, $2, 'Zero', 'zero', 5, 0, 'open')",
      [f.orgA, f.wfA],
      ['23514'],
    );
    return `role 'admin': ${role}; expected_days 0: ${days}`;
  });

  await check('jsonb em login_throttle.failures', async () => {
    const emailKey = `${EMAIL_MARK}${runId}-throttle@example.invalid`;
    const failures = [1766361600000, 1766361601000];
    await withRetry(() =>
      db.query('INSERT INTO login_throttle (email_key, failures) VALUES ($1, $2::jsonb)', [emailKey, JSON.stringify(failures)]),
    );
    await withRetry(() =>
      db.query('UPDATE login_throttle SET failures = failures || $2::jsonb WHERE email_key = $1', [emailKey, JSON.stringify([1766361602000])]),
    );
    const row = await one(
      db,
      'SELECT failures, jsonb_array_length(failures) AS n, failures @> $2::jsonb AS has FROM login_throttle WHERE email_key = $1',
      [emailKey, JSON.stringify([1766361602000])],
    );
    const parsed = row['failures'];
    if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== failures[0] || row['n'] !== 3 || row['has'] !== true) {
      throw new Error(`lido: ${JSON.stringify(row)}`);
    }
    const defaultKey = `${EMAIL_MARK}${runId}-default@example.invalid`;
    await withRetry(() => db.query('INSERT INTO login_throttle (email_key) VALUES ($1)', [defaultKey]));
    const empty = await one(db, 'SELECT failures FROM login_throttle WHERE email_key = $1', [defaultKey]);
    if (!Array.isArray(empty['failures']) || empty['failures'].length !== 0) throw new Error(`padrão: ${JSON.stringify(empty)}`);
    const invalid = await expectError(
      db,
      'INSERT INTO login_throttle (email_key, failures) VALUES ($1, $2::jsonb)',
      [`${EMAIL_MARK}${runId}-bad@example.invalid`, '[1,'],
      ['22P02'],
    );
    return `gravação, ||, @>, jsonb_array_length e padrão '[]' ok; o pg devolve array JS; JSON inválido recusado com ${invalid}`;
  });

  await check('jsonb em imports.skipped', async () => {
    const id = await insertId(
      db,
      "INSERT INTO imports (organization_id, workflow_id, stage_id, created_by, status, total_rows) VALUES ($1, $2, $3, $4, 'running', 3)",
      [f.orgA, f.wfA, f.stageA0, f.userA],
    );
    const before = await one(db, 'SELECT skipped FROM imports WHERE id = $1', [id]);
    await withRetry(() =>
      db.query("UPDATE imports SET skipped = $2::jsonb, status = 'committed', finished_at = now() WHERE id = $1", [
        id,
        JSON.stringify({ invalid: 2, duplicate: 1 }),
      ]),
    );
    const after = await one(db, "SELECT skipped, (skipped->>'invalid')::int AS invalid FROM imports WHERE id = $1", [id]);
    if (JSON.stringify(before['skipped']) !== '{}' || after['invalid'] !== 2) {
      throw new Error(`antes ${JSON.stringify(before)}, depois ${JSON.stringify(after)}`);
    }
    return `padrão '{}' e leitura com ->> ok (${JSON.stringify(after['skipped'])})`;
  });
}

async function checkOptimisticConflicts(a: pg.Client, b: pg.Client, f: Fixture): Promise<void> {
  await check('Conflito otimista: duas transações atualizam o mesmo workflow', async () => {
    let conflict: unknown;
    await a.query('BEGIN');
    await b.query('BEGIN');
    try {
      await a.query('UPDATE workflows SET name = $1 WHERE id = $2', ['Validação A', f.wfA]);
      await b.query('UPDATE workflows SET name = $1 WHERE id = $2', ['Validação B', f.wfA]);
      await a.query('COMMIT');
      try {
        await b.query('COMMIT');
      } catch (error) {
        conflict = error;
      }
    } finally {
      await rollbackQuietly(a);
      await rollbackQuietly(b);
    }
    if (conflict === undefined) throw new Error('as duas transações gravaram; esperava erro de serialização');
    const code = sqlState(conflict);
    const message = (conflict as Error).message;
    if (code !== '40001') throw conflict;

    // Repete a transação perdedora, como o withTx da API
    let attempts = 0;
    await withRetry(async () => {
      attempts++;
      await b.query('BEGIN');
      try {
        await b.query('UPDATE workflows SET name = $1 WHERE id = $2', ['Validação B', f.wfA]);
        await b.query('COMMIT');
      } catch (error) {
        await rollbackQuietly(b);
        throw error;
      }
    });
    const final = await one(a, 'SELECT name FROM workflows WHERE id = $1', [f.wfA]);
    if (final['name'] !== 'Validação B') throw new Error(`nome final ${String(final['name'])}`);
    return `a primeira grava, a segunda recebe SQLSTATE ${code} no COMMIT ("${message}"); repetida, gravou em ${attempts} tentativa(s)`;
  });

  await check('Conflito otimista com FK: excluir etapa enquanto outra transação insere visitante nela', async () => {
    const stage = await insertId(
      a,
      "INSERT INTO stages (organization_id, workflow_id, name, name_key, position, kind) VALUES ($1, $2, 'Temporária', 'temporaria', 7, 'open')",
      [f.orgA, f.wfA],
    );
    let conflict: unknown;
    await a.query('BEGIN');
    await b.query('BEGIN');
    try {
      await a.query('DELETE FROM stages WHERE id = $1', [stage]);
      await b.query(
        "INSERT INTO visitors (organization_id, workflow_id, stage_id, full_name, first_visit_date) VALUES ($1, $2, $3, 'Concorrente', '2026-12-21')",
        [f.orgA, f.wfA, stage],
      );
      await a.query('COMMIT');
      try {
        await b.query('COMMIT');
      } catch (error) {
        conflict = error;
      }
    } finally {
      await rollbackQuietly(a);
      await rollbackQuietly(b);
    }
    if (conflict === undefined) throw new Error('o visitante foi gravado apontando para uma etapa excluída');
    if (sqlState(conflict) !== '40001') throw conflict;
    return `SQLSTATE 40001 no COMMIT ("${(conflict as Error).message}")`;
  });
}

async function checkBatches(db: pg.Client, f: Fixture): Promise<void> {
  const visitorHead = (cols: string) =>
    `INSERT INTO visitors (organization_id, workflow_id, stage_id, import_id, first_visit_date, visible, ${cols})`;

  await check(`Lote de ${BATCH_ROWS} linhas em uma transação (visitantes com campos da planilha no tamanho máximo)`, async () => {
    const importId = await insertId(
      db,
      "INSERT INTO imports (organization_id, workflow_id, stage_id, created_by, status, total_rows) VALUES ($1, $2, $3, $4, 'running', $5)",
      [f.orgA, f.wfA, f.stageA0, f.userA, BATCH_ROWS],
    );
    const rows = Array.from({ length: BATCH_ROWS }, () => [text(255), phone13(), text(300)]);
    const insert = multiRowInsert(
      visitorHead('full_name, phone, address'),
      [f.orgA, f.wfA, f.stageA0, importId, '2026-12-21'],
      '$1, $2, $3, $4, $5::date, false',
      rows,
    );
    const started = Date.now();
    const inserted = await withRetry(async () => {
      await db.query('BEGIN');
      try {
        const r = await db.query(insert.sql, insert.params);
        await db.query('COMMIT');
        return r.rowCount;
      } catch (error) {
        await rollbackQuietly(db);
        throw error;
      }
    });
    const insertMs = Date.now() - started;

    // Publicação como na importação: 2.900 visitantes + 1 linha de imports na mesma transação
    const published = await withRetry(async () => {
      await db.query('BEGIN');
      try {
        const r = await db.query('UPDATE visitors SET visible = true WHERE import_id = $1 AND visible = false', [importId]);
        await db.query("UPDATE imports SET status = 'committed', created_count = $2, finished_at = now() WHERE id = $1", [
          importId,
          r.rowCount,
        ]);
        await db.query('COMMIT');
        return r.rowCount;
      } catch (error) {
        await rollbackQuietly(db);
        throw error;
      }
    });
    const count = await one(db, 'SELECT count(*)::int AS n FROM visitors WHERE import_id = $1 AND visible', [importId]);
    if (inserted !== BATCH_ROWS || published !== BATCH_ROWS || count['n'] !== BATCH_ROWS) {
      throw new Error(`inseridas ${inserted}, publicadas ${published}, visíveis ${String(count['n'])}`);
    }
    return `INSERT de ${BATCH_ROWS} linhas em ${insertMs} ms; UPDATE de publicação com ${BATCH_ROWS + 1} linhas ok`;
  });

  await check('Lote no formato da importação: visitantes + eventos + tags (floor(2900/3) = 966 de cada)', async () => {
    const perEntity = Math.floor(BATCH_ROWS / 3);
    const ids = Array.from({ length: perEntity }, () => randomUUID());
    const names = ids.map(() => text(60));
    const phones = ids.map(() => phone13());
    const total = await withRetry(async () => {
      await db.query('BEGIN');
      try {
        const v = await db.query(
          `${visitorHead('id, full_name, phone')}
           SELECT $1::uuid, $2::uuid, $3::uuid, NULL::uuid, $4::date, false, t.id, t.full_name, t.phone
             FROM unnest($5::uuid[], $6::text[], $7::text[]) AS t(id, full_name, phone)`,
          [f.orgA, f.wfA, f.stageA0, '2026-12-21', ids, names, phones],
        );
        const e = await db.query(
          `INSERT INTO visitor_events (organization_id, visitor_id, type, origin, to_stage_id, to_stage_name, to_position, to_kind, actor_id, actor_name)
           SELECT $1::uuid, v, 'created', 'importacao', $2::uuid, 'Primeira visita', 0, 'open', $3::uuid, 'Validação' FROM unnest($4::uuid[]) AS v`,
          [f.orgA, f.stageA0, f.userA, ids],
        );
        const t = await db.query(
          'INSERT INTO visitor_tags (visitor_id, tag_id, organization_id) SELECT v, $1::uuid, $2::uuid FROM unnest($3::uuid[]) AS v',
          [f.tagA, f.orgA, ids],
        );
        await db.query('COMMIT');
        return (v.rowCount ?? 0) + (e.rowCount ?? 0) + (t.rowCount ?? 0);
      } catch (error) {
        await rollbackQuietly(db);
        throw error;
      }
    });
    if (total !== perEntity * 3) throw new Error(`gravou ${total} linhas`);
    return `${total} linhas em 3 tabelas numa transação, com INSERT ... SELECT FROM unnest(arrays)`;
  });

  await check(`Limite: ${TX_ROW_LIMIT + 1} linhas numa transação são recusadas`, async () => {
    const rows = Array.from({ length: TX_ROW_LIMIT + 1 }, () => [text(20)]);
    const insert = multiRowInsert(visitorHead('full_name'), [f.orgA, f.wfA, f.stageA0, null, '2026-12-21'], '$1, $2, $3, $4, $5::date, false', rows);
    let refused: unknown;
    await db.query('BEGIN');
    try {
      await db.query(insert.sql, insert.params);
      await db.query('COMMIT');
    } catch (error) {
      refused = error;
    } finally {
      await rollbackQuietly(db);
    }
    if (refused === undefined) throw new Error(`${TX_ROW_LIMIT + 1} linhas foram gravadas numa transação`);
    return `recusado com ${describeError(refused)}`;
  });

  await check(
    `Pior caso de bytes: ${BATCH_ROWS} visitantes com todos os textos no tamanho máximo`,
    async () => {
      const rows = Array.from({ length: BATCH_ROWS }, () => [text(255), phone13(), text(254), text(300), text(255), text(2000)]);
      const insert = multiRowInsert(
        visitorHead('full_name, phone, email, address, origin, notes'),
        [f.orgA, f.wfA, f.stageA0, null, '2026-12-21'],
        '$1, $2, $3, $4, $5::date, false',
        rows,
      );
      const bytes = rows.reduce((sum, r) => sum + r.reduce<number>((s, v) => s + String(v).length, 0), 0);
      await db.query('BEGIN');
      try {
        await db.query(insert.sql, insert.params);
        await db.query('COMMIT');
      } catch (error) {
        await rollbackQuietly(db);
        throw new Error(`${(bytes / 1048576).toFixed(1)} MiB de texto recusados: ${describeError(error)}`);
      }
      return `${(bytes / 1048576).toFixed(1)} MiB de texto aceitos numa transação`;
    },
    true,
  );
}

async function checkAppUser(target: DsqlTarget, f: Fixture): Promise<void> {
  const c = await connectAdmin(target, 'visitantes-validate-app-user');
  try {
    try {
      await c.query('SET ROLE app_user');
    } catch (error) {
      report('app_user via SET ROLE', false, `SET ROLE não disponível (${describeError(error)}); conferido só pelo catálogo`, true);
      return;
    }
    await check('app_user: lê e grava domínio (com FKs), mas não escreve em organizations nem lê schema_migrations', async () => {
      await c.query('SELECT count(*) FROM organizations');
      await c.query('BEGIN');
      try {
        await c.query(
          "INSERT INTO visitors (organization_id, workflow_id, stage_id, full_name, first_visit_date) VALUES ($1, $2, $3, 'app_user', '2026-12-21')",
          [f.orgA, f.wfA, f.stageA0],
        );
      } finally {
        await rollbackQuietly(c);
      }
      const org = await expectError(c, 'INSERT INTO organizations (name) VALUES ($1)', [`${ORG_MARK} app_user`], ['42501']);
      const mig = await expectError(c, 'SELECT count(*) FROM schema_migrations', [], ['42501']);
      const ddl = await expectError(c, `CREATE TABLE ${APP_USER_PROBE_TABLE} (id int PRIMARY KEY)`, [], ['42501']);
      return `INSERT em visitors ok; organizations: ${org}; schema_migrations: ${mig}; CREATE TABLE: ${ddl}`;
    });
  } finally {
    await c.end();
  }
}

/** Apaga em lotes de 1.000 (abaixo do limite de 3.000 linhas por transação). `keys`: colunas da chave, separadas por vírgula. */
async function batchDelete(db: pg.Client, table: string, keys: string, where: string, params: unknown[]): Promise<number> {
  let total = 0;
  for (;;) {
    const r = await withRetry(() =>
      db.query(`DELETE FROM ${table} WHERE (${keys}) IN (SELECT ${keys} FROM ${table} WHERE ${where} LIMIT 1000)`, params),
    );
    total += r.rowCount ?? 0;
    if (!r.rowCount) return total;
  }
}

async function cleanup(target: DsqlTarget, createdOrgIds: readonly string[], label: string): Promise<void> {
  const db = await connectAdmin(target, 'visitantes-validate-cleanup');
  try {
    const found = await withRetry(() => db.query<Row>('SELECT id FROM organizations WHERE starts_with(name, $1)', [ORG_MARK]));
    const orgs = [...new Set([...createdOrgIds, ...found.rows.map((r) => String(r['id']))])];
    const byOrg = 'organization_id = ANY($1::uuid[])';
    const deleted: Record<string, number> = {};
    deleted['visitor_tags'] = await batchDelete(db, 'visitor_tags', 'visitor_id, tag_id', byOrg, [orgs]);
    for (const table of ['notes', 'visitor_events', 'visitors', 'imports', 'stages', 'workflows', 'tags']) {
      deleted[table] = await batchDelete(db, table, 'id', byOrg, [orgs]);
    }
    const userWhere = 'organization_id = ANY($1::uuid[]) OR starts_with(email_key, $2)';
    const users = await withRetry(() => db.query<Row>(`SELECT id FROM users WHERE ${userWhere}`, [orgs, EMAIL_MARK]));
    const userIds = users.rows.map((r) => String(r['id']));
    deleted['auth_tokens'] = await batchDelete(db, 'auth_tokens', 'id', 'user_id = ANY($1::uuid[]) OR starts_with(token_hash, $2)', [userIds, TOKEN_MARK]);
    deleted['sessions'] = await batchDelete(db, 'sessions', 'id', 'user_id = ANY($1::uuid[])', [userIds]);
    deleted['users'] = await batchDelete(db, 'users', 'id', userWhere, [orgs, EMAIL_MARK]);
    deleted['login_throttle'] = await batchDelete(db, 'login_throttle', 'email_key', 'starts_with(email_key, $1)', [EMAIL_MARK]);
    deleted['organizations'] = await batchDelete(db, 'organizations', 'id', 'id = ANY($1::uuid[]) OR starts_with(name, $2)', [orgs, ORG_MARK]);

    const probe = await db.query<Row>('SELECT to_regclass($1) IS NOT NULL AS present', [`public.${APP_USER_PROBE_TABLE}`]);
    if (probe.rows[0]?.['present'] === true) await db.query(`DROP TABLE ${APP_USER_PROBE_TABLE}`);
    const tables = await db.query<Row>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
    const expected = new Set<string>([...DOMAIN_TABLES, 'schema_migrations']);
    const extraTables = tables.rows.map((r) => String(r['table_name'])).filter((t) => !expected.has(t));

    const counts: Record<string, number> = {};
    for (const table of DOMAIN_TABLES) {
      const r = await withRetry(() => db.query<Row>(`SELECT count(*)::int AS n FROM ${table}`));
      counts[table] = Number(r.rows[0]?.['n']);
    }
    const leftovers = Object.entries(counts).filter(([, n]) => n > 0);
    const migrations = await db.query<Row>('SELECT count(*)::int AS n FROM schema_migrations');
    const removed = Object.entries(deleted).filter(([, n]) => n > 0).map(([t, n]) => `${t} ${n}`).join(', ');
    report(
      label,
      leftovers.length === 0 && extraTables.length === 0,
      `apagadas: ${removed || 'nada'}; linhas restantes nas tabelas de domínio: ${
        leftovers.length === 0 ? 'nenhuma' : JSON.stringify(Object.fromEntries(leftovers))
      }; tabelas fora do schema: ${extraTables.length === 0 ? 'nenhuma' : extraTables.join(', ')}; schema_migrations: ${String(
        migrations.rows[0]?.['n'],
      )} registros`,
    );
  } finally {
    await db.end();
  }
}

async function main(): Promise<void> {
  const target = dsqlTargetFromEnv();
  const runId = randomBytes(4).toString('hex');
  console.log(`Validando ${target.endpoint} (execução ${runId})`);
  const orgIds: string[] = [];
  const a = await connectAdmin(target, 'visitantes-validate-a');
  const b = await connectAdmin(target, 'visitantes-validate-b');
  try {
    await cleanup(target, [], 'Limpeza inicial (sobras de execução interrompida)');
    await checkSchema(a);
    const f = await setup(a, runId, orgIds);
    await checkUniques(a, f);
    await checkForeignKeys(a, runId, f);
    await checkConstraintsAndJson(a, runId, f);
    await checkOptimisticConflicts(a, b, f);
    await checkBatches(a, f);
    await checkAppUser(target, f);
  } catch (error) {
    report('Execução', false, describeError(error));
  } finally {
    await a.end().catch(() => {});
    await b.end().catch(() => {});
    // A limpeza abre conexão nova e é repetida se a rede cair no meio
    for (let attempt = 1; ; attempt++) {
      try {
        await cleanup(target, orgIds, 'Limpeza final');
        break;
      } catch (error) {
        if (attempt >= 3) {
          report('Limpeza final', false, `${describeError(error)}; rode o script de novo para limpar`);
          break;
        }
        console.error(`limpeza falhou (${describeError(error)}), tentando de novo`);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }
  const failed = results.filter((r) => !r.ok && !r.informational);
  console.log(`\n${results.length - failed.length}/${results.length} verificações sem falha`);
  if (failed.length > 0) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(describeError(error));
    process.exitCode = 1;
  });
}
