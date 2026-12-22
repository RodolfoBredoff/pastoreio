// CLI cleanup-org contra o PGlite com as migrations reais. A conexão é a do superusuário (`admin` de
// test/db.ts), como o papel admin do DSQL. Nenhum teste chama a AWS.
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SqlClient } from '../db/client.ts';
import { useTestDb } from '../test/db.ts';
import {
  createEvent,
  createNote,
  createOrg,
  createSession,
  createTag,
  createUser,
  createVisitor,
  createWorkflow,
  seedOrg,
  type OrgRow,
} from '../test/factories.ts';
import {
  CleanupError,
  cleanupOrganization,
  countOrgRows,
  EXIT_FAILED,
  EXIT_OK,
  ORG_TABLES,
  parseCleanupArgs,
  runCleanupCli,
  type CleanupIo,
  type OrgCounts,
} from './cleanup-org.ts';

const t = useTestDb();
const SMOKE_NAME = '__smoke__teste1';

async function addToken(sql: SqlClient, userId: string): Promise<void> {
  await sql.query(
    "INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at) VALUES ($1, 'invite', $2, now() + interval '7 days')",
    [userId, randomBytes(32).toString('hex')],
  );
}

async function addThrottle(sql: SqlClient, emailKey: string): Promise<void> {
  await sql.query("INSERT INTO login_throttle (email_key, failures) VALUES ($1, '[1]'::jsonb)", [emailKey]);
}

/** Organização com pelo menos uma linha em cada tabela de domínio. */
async function fullOrg(sql: SqlClient, name: string, visitors = 3): Promise<{ org: OrgRow; emailKeys: string[] }> {
  const org = await createOrg(sql, { name });
  const gestor = await createUser(sql, { org, role: 'gestor' });
  const acolhedor = await createUser(sql, { org, role: 'acolhedor' });
  const workflow = await createWorkflow(sql, { org, createdBy: gestor });
  const tag = await createTag(sql, { org });
  for (let i = 0; i < visitors; i++) {
    const visitor = await createVisitor(sql, { workflow, responsible: acolhedor, tags: [tag] });
    await createNote(sql, { visitor, author: gestor, isContact: i === 0 });
    await createEvent(sql, { visitor, type: 'created', actor: gestor });
  }
  await sql.query(
    `INSERT INTO imports (organization_id, workflow_id, stage_id, created_by, status, total_rows)
     VALUES ($1, $2, $3, $4, 'committed', 1)`,
    [org.id, workflow.id, workflow.stages[0]!.id, gestor.id],
  );
  await addToken(sql, gestor.id);
  await createSession(sql, gestor);
  await createSession(sql, acolhedor);
  await addThrottle(sql, gestor.emailKey);
  return { org, emailKeys: [gestor.emailKey, acolhedor.emailKey] };
}

function zeros(): OrgCounts {
  return Object.fromEntries(ORG_TABLES.map((table) => [table, 0])) as OrgCounts;
}

async function totals(sql: SqlClient): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of ORG_TABLES) {
    const { rows } = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
    out[table] = Number(rows[0]?.n);
  }
  return out;
}

describe('cleanupOrganization', () => {
  it('apaga todas as linhas da Organização de teste, em lotes, sem tocar em outra Organização', async () => {
    const sql = t().admin;
    const real = await fullOrg(sql, 'Igreja de Verdade');
    // Outra organização sem nada além de um usuário com throttle, para conferir o filtro por email_key.
    const loose = await seedOrg(sql, { name: 'Outra Igreja' });
    await addThrottle(sql, loose.gestor.emailKey);
    const smoke = await fullOrg(sql, SMOKE_NAME, 5);

    const realBefore = await countOrgRows(sql, real.org.id);
    const looseBefore = await countOrgRows(sql, loose.org.id);
    const smokeBefore = await countOrgRows(sql, smoke.org.id);
    for (const table of ORG_TABLES) expect(smokeBefore[table], table).toBeGreaterThan(0);

    const result = await cleanupOrganization(sql, { orgId: smoke.org.id, confirmName: SMOKE_NAME, batchSize: 2 });

    expect(result.dryRun).toBe(false);
    expect(result.before).toEqual(smokeBefore);
    expect(result.deleted).toEqual(smokeBefore);
    expect(result.after).toEqual(zeros());
    // As linhas de login_throttle da organização de teste somem mesmo sem os usuários (chaves lidas no começo).
    expect(await countOrgRows(sql, smoke.org.id, smoke.emailKeys)).toEqual(zeros());
    expect(await countOrgRows(sql, real.org.id)).toEqual(realBefore);
    expect(await countOrgRows(sql, loose.org.id)).toEqual(looseBefore);
    expect(realBefore.login_throttle).toBe(1);
    expect(looseBefore.login_throttle).toBe(1);
  });

  it('dry-run só conta', async () => {
    const sql = t().admin;
    const smoke = await fullOrg(sql, SMOKE_NAME);
    const before = await totals(sql);

    const result = await cleanupOrganization(sql, { orgId: smoke.org.id, confirmName: SMOKE_NAME, dryRun: true });

    expect(result.dryRun).toBe(true);
    expect(result.deleted).toEqual({});
    expect(result.before.visitors).toBe(3);
    expect(await totals(sql)).toEqual(before);
  });

  it('recusa sem apagar nada: nome diferente, sem o prefixo, Organização inexistente ou id inválido', async () => {
    const sql = t().admin;
    const real = await fullOrg(sql, 'Igreja de Verdade');
    const smoke = await fullOrg(sql, SMOKE_NAME);
    const before = await totals(sql);

    const attempts = [
      // id da organização de verdade com o nome de teste
      { orgId: real.org.id, confirmName: SMOKE_NAME },
      // nome de verdade (sem o prefixo)
      { orgId: real.org.id, confirmName: 'Igreja de Verdade' },
      // só o prefixo
      { orgId: smoke.org.id, confirmName: '__smoke__' },
      // nome quase igual
      { orgId: smoke.org.id, confirmName: `${SMOKE_NAME} ` },
      { orgId: smoke.org.id, confirmName: '__SMOKE__teste1' },
      { orgId: randomUUID(), confirmName: SMOKE_NAME },
      { orgId: 'nao-e-uuid', confirmName: SMOKE_NAME },
    ];
    for (const attempt of attempts) {
      await expect(cleanupOrganization(sql, attempt), JSON.stringify(attempt)).rejects.toBeInstanceOf(CleanupError);
    }
    expect(await totals(sql)).toEqual(before);
  });

  it('a mensagem de recusa não mostra o nome gravado de outra Organização', async () => {
    const sql = t().admin;
    const real = await createOrg(sql, { name: 'Igreja Secreta' });
    const error = await cleanupOrganization(sql, { orgId: real.id, confirmName: SMOKE_NAME }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CleanupError);
    expect((error as Error).message).not.toContain('Igreja Secreta');
  });
});

describe('runCleanupCli', () => {
  function io(sql: SqlClient): CleanupIo & { lines: string[]; errors: string[]; closed: () => boolean } {
    const lines: string[] = [];
    const errors: string[] = [];
    let closed = false;
    return {
      lines,
      errors,
      closed: () => closed,
      connect: async () => ({
        sql,
        label: 'pglite',
        close: async () => {
          closed = true;
        },
      }),
      out: (line) => lines.push(line),
      err: (line) => errors.push(line),
    };
  }

  it('apaga, mostra só contagens e sai com 0; repetir sai com 1 (Organização não existe mais)', async () => {
    const sql = t().admin;
    const smoke = await fullOrg(sql, SMOKE_NAME);
    const emails = (await sql.query<{ email: string }>('SELECT email FROM users WHERE organization_id = $1', [smoke.org.id])).rows;

    const first = io(sql);
    expect(await runCleanupCli(['--org', smoke.org.id, '--confirm-name', SMOKE_NAME], first)).toBe(EXIT_OK);
    expect(first.closed()).toBe(true);
    const output = [...first.lines, ...first.errors].join('\n');
    expect(output).toContain('nenhuma linha sobrou nas 13 tabelas');
    for (const { email } of emails) expect(output).not.toContain(email);
    expect(await countOrgRows(sql, smoke.org.id, smoke.emailKeys)).toEqual(zeros());

    const second = io(sql);
    expect(await runCleanupCli(['--org', smoke.org.id, '--confirm-name', SMOKE_NAME], second)).toBe(EXIT_FAILED);
    expect(second.errors.join('\n')).toContain('não encontrada');
  });

  it('argumentos inválidos saem com 1 sem conectar', async () => {
    const sql = t().admin;
    for (const argv of [[], ['--org', randomUUID()], ['--org', randomUUID(), '--confirm-name', 'Igreja'], ['--x']]) {
      let connected = false;
      const cli = io(sql);
      const code = await runCleanupCli(argv, {
        ...cli,
        connect: async () => {
          connected = true;
          return cli.connect();
        },
      });
      expect(code, argv.join(' ')).toBe(EXIT_FAILED);
      expect(connected).toBe(false);
    }
    expect(parseCleanupArgs(['--help'])).toEqual({ mode: 'help' });
  });
});
