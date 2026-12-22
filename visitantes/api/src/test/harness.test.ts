// Confere o ambiente de testes de integração: banco PGlite com as migrations, fábricas e chamada ao
// handler (tarefa 7.6, Req. 2.2).
import { nameKey } from '@visitantes/shared/names';
import { todayInSaoPaulo } from '@visitantes/shared/dates';
import { describe, expect, it } from 'vitest';
import { verifyPassword } from '../auth/password.ts';
import { authenticate, hashSessionToken } from '../auth/session.ts';
import { getDb } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { call, cookieFrom, TEST_SECRETS, useApi } from './call.ts';
import {
  createOrg,
  createSession,
  createUser,
  createWorkflow,
  seedOrg,
  TEMPLATE_STAGES,
  TEST_PASSWORD,
} from './factories.ts';

const DOMAIN_TABLES = [
  'auth_tokens', 'imports', 'login_throttle', 'notes', 'organizations', 'sessions', 'stages', 'tags', 'users',
  'visitor_events', 'visitor_tags', 'visitors', 'workflows',
];

const t = useApi();

describe('banco de teste (PGlite)', () => {
  it('aplica as migrations no dialeto postgres: índices sem ASYNC e só o arquivo dsql-only pulado', async () => {
    const { migrations, tables, admin } = t();
    expect(migrations.skipped).toEqual(['024_app_user_iam_grant.sql']);
    expect(migrations.applied).toHaveLength(25);
    expect(tables).toEqual(DOMAIN_TABLES);
    const indexes = await admin.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'idx_%'",
    );
    expect(indexes.rows).toHaveLength(9);
  });

  it('a API conecta como app_user, com os privilégios da Lambda; admin é superusuário', async () => {
    const conn = await getDb().connect();
    try {
      expect((await conn.query('SELECT current_user AS u')).rows).toEqual([{ u: 'app_user' }]);
      await conn.query('SELECT count(*) FROM organizations');
      await expect(conn.query("INSERT INTO organizations (name) VALUES ('x')")).rejects.toMatchObject({ code: '42501' });
      await expect(conn.query('SELECT 1 FROM schema_migrations')).rejects.toMatchObject({ code: '42501' });
    } finally {
      conn.release();
    }
    expect((await t().admin.query('SELECT current_user AS u')).rows).toEqual([{ u: 'postgres' }]);
  });

  it('withTx sobre getDb() grava no COMMIT e desfaz tudo num erro', async () => {
    const org = await createOrg(t().admin);
    await withTx(getDb(), async (tx) => {
      await tx.query("INSERT INTO tags (organization_id, name, name_key, color) VALUES ($1, 'A', 'a', 'blue')", [org.id]);
    });
    await expect(
      withTx(getDb(), async (tx) => {
        await tx.query("INSERT INTO tags (organization_id, name, name_key, color) VALUES ($1, 'B', 'b', 'blue')", [org.id]);
        await tx.query("INSERT INTO tags (organization_id, name, name_key, color) VALUES ($1, 'a', 'a', 'red')", [org.id]);
      }),
    ).rejects.toMatchObject({ code: '23505' });
    expect((await t().admin.query('SELECT name FROM tags')).rows).toEqual([{ name: 'A' }]);
  });

  it('duas transações ao mesmo tempo esperam a vez em vez de se misturar na sessão única', async () => {
    const org = await createOrg(t().admin);
    const insert = (name: string) =>
      withTx(getDb(), async (tx) => {
        await tx.query("INSERT INTO tags (organization_id, name, name_key, color) VALUES ($1, $2, $2, 'blue')", [org.id, name]);
        await tx.query('SELECT pg_sleep(0.01)');
      });
    await Promise.all([insert('x'), insert('y')]);
    expect((await t().admin.query('SELECT name FROM tags ORDER BY name')).rows).toEqual([{ name: 'x' }, { name: 'y' }]);
  });

  it('converte parâmetros e resultados como o pg', async () => {
    const { admin } = t();
    const { rows } = await admin.query('SELECT count(*) AS n, $1::jsonb AS j, $2::date AS d', [{ a: [1] }, '2026-03-01']);
    expect(rows[0]?.['n']).toBe('1'); // int8 vem como texto no pg
    expect(rows[0]?.['j']).toEqual({ a: [1] });
    expect(rows[0]?.['d']).toBeInstanceOf(Date);
    // O pg manda array JS como literal de array do Postgres, que não é JSON válido
    await expect(admin.query('SELECT $1::jsonb', [[1, 2]])).rejects.toMatchObject({ code: '22P02' });
  });

  it('reset() apaga as linhas e mantém o schema', async () => {
    await seedOrg(t().admin);
    await t().reset();
    for (const table of DOMAIN_TABLES) {
      expect((await t().admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows, table).toEqual([{ n: 0 }]);
    }
  });
});

describe('fábricas', () => {
  it('seedOrg grava uma organização coerente', async () => {
    const { admin } = t();
    const { org, gestor, acolhedor, workflow, tag, visitor } = await seedOrg(admin);
    const other = await seedOrg(admin);

    // Toda linha filha está na organização do pai (Req. 2.2)
    const incoherent = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM stages s JOIN workflows w ON w.id = s.workflow_id
           WHERE s.organization_id <> w.organization_id) AS stages,
         (SELECT count(*)::int FROM visitors v JOIN workflows w ON w.id = v.workflow_id JOIN stages s ON s.id = v.stage_id
           WHERE v.organization_id <> w.organization_id OR s.workflow_id <> v.workflow_id) AS visitors,
         (SELECT count(*)::int FROM visitors v JOIN users u ON u.id IN (v.responsible_id, v.created_by)
           WHERE u.organization_id <> v.organization_id) AS people,
         (SELECT count(*)::int FROM visitor_tags vt JOIN visitors v ON v.id = vt.visitor_id JOIN tags t ON t.id = vt.tag_id
           WHERE vt.organization_id <> v.organization_id OR t.organization_id <> v.organization_id) AS tags`,
    );
    expect(incoherent.rows).toEqual([{ stages: 0, visitors: 0, people: 0, tags: 0 }]);
    const perOrg = await admin.query(
      `SELECT o.id,
         (SELECT count(*)::int FROM users WHERE organization_id = o.id) AS users,
         (SELECT count(*)::int FROM stages WHERE organization_id = o.id) AS stages,
         (SELECT count(*)::int FROM visitors WHERE organization_id = o.id) AS visitors
       FROM organizations o ORDER BY o.id`,
    );
    expect(perOrg.rows).toEqual(
      [org.id, other.org.id].sort().map((id) => ({ id, users: 2, stages: TEMPLATE_STAGES.length, visitors: 1 })),
    );

    const stages = await admin.query(
      'SELECT name, name_key, position, kind, organization_id FROM stages WHERE workflow_id = $1 ORDER BY position',
      [workflow.id],
    );
    expect(stages.rows).toEqual(
      TEMPLATE_STAGES.map((s, i) => ({
        name: s.name,
        name_key: nameKey(s.name),
        position: i,
        kind: s.kind ?? 'open',
        organization_id: org.id,
      })),
    );
    expect(workflow.stages.map((s) => [s.name, s.position, s.kind])).toEqual(
      stages.rows.map((s) => [s['name'], s['position'], s['kind']]),
    );
    const v = await admin.query(
      `SELECT v.organization_id, v.stage_id, v.responsible_id, v.created_by, v.phone, v.first_visit_date::text AS first_visit_date,
              s.workflow_id AS stage_workflow, array_agg(vt.tag_id) AS tags
         FROM visitors v JOIN stages s ON s.id = v.stage_id JOIN visitor_tags vt ON vt.visitor_id = v.id
        WHERE v.id = $1 GROUP BY v.id, s.workflow_id`,
      [visitor.id],
    );
    expect(v.rows).toEqual([
      {
        organization_id: org.id,
        stage_id: workflow.stages[0]?.id,
        responsible_id: acolhedor.id,
        created_by: acolhedor.id,
        phone: '11987654321',
        first_visit_date: todayInSaoPaulo(new Date()),
        stage_workflow: workflow.id,
        tags: [tag.id],
      },
    ]);
    expect([gestor.role, acolhedor.role]).toEqual(['gestor', 'acolhedor']);
  });

  it('usuários: perfis, situações, e-mail com chave em minúsculas e convidado sem senha', async () => {
    const { admin } = t();
    const org = await createOrg(admin);
    const invited = await createUser(admin, { org, role: 'gestor', status: 'invited', email: ' Ana@Igreja.org ' });
    const off = await createUser(admin, { org, status: 'deactivated', phone: '(21) 3333-4444' });
    const { rows } = await admin.query(
      'SELECT email, email_key, role, status, password_hash, phone FROM users WHERE id = ANY($1::uuid[]) ORDER BY role DESC',
      [[invited.id, off.id]],
    );
    expect(rows).toEqual([
      { email: 'Ana@Igreja.org', email_key: 'ana@igreja.org', role: 'gestor', status: 'invited', password_hash: null, phone: null },
      {
        email: off.email,
        email_key: off.emailKey,
        role: 'acolhedor',
        status: 'deactivated',
        password_hash: off.passwordHash,
        phone: '2133334444',
      },
    ]);
    // Hash real com o custo baixo das fábricas, e a senha padrão confere
    expect(off.passwordHash).toMatch(/^scrypt\$10\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$/);
    expect(await verifyPassword(TEST_PASSWORD, off.passwordHash)).toBe(true);
  });

  it('workflow arquivado ocupa o slot com o próprio id e pode repetir o nome de um ativo', async () => {
    const { admin } = t();
    const org = await createOrg(admin);
    await createWorkflow(admin, { org, name: 'Visitantes' });
    const old = await createWorkflow(admin, { org, name: 'visitantes', archived: true, stages: [] });
    expect(old.uniqueSlot).toBe(old.id);
    expect(old.stages).toEqual([]);
  });

  it('createSession grava o hash de auth/session.ts e authenticate() encontra a sessão', async () => {
    const { admin } = t();
    const { gestor } = await seedOrg(admin);
    const s = await createSession(admin, gestor);
    expect(s.tokenHash).toBe(hashSessionToken(s.token, TEST_SECRETS.sessionPepper));
    const found = await authenticate({ cookies: [s.cookie], pepper: TEST_SECRETS.sessionPepper, db: getDb, now: Date.now() });
    expect(found?.session.actor).toEqual({ userId: gestor.id, orgId: gestor.organizationId, role: 'gestor' });
  });
});

describe('call() no handler', () => {
  it('GET /api/health responde 200', async () => {
    const res = await call('GET', '/api/health');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
    expect(res.logs).toContainEqual(expect.objectContaining({ msg: 'request', status: 200 }));
  });

  it('sem X-Origin-Verify responde 403', async () => {
    const res = await call('GET', '/api/health', { headers: { 'X-Origin-Verify': null } });
    expect(res.status).toBe(403);
    expect(res.json).toEqual({ error: 'Acesso negado' });
  });

  it('rota não pública sem cookie responde 401', async () => {
    const res = await call('GET', '/api/me');
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: 'Sua sessão expirou. Entre novamente.' });
  });

  it('com o cookie de createSession a requisição passa da autenticação', async () => {
    const { acolhedor } = await seedOrg(t().admin);
    const s = await createSession(t().admin, acolhedor, { lastSeenAt: new Date(Date.now() - 11 * 60_000) });
    const res = await call('GET', '/api/me', { session: s });
    expect(res.status).not.toBe(401);
    // last_seen_at tinha mais de 10 min: a sessão foi renovada e o cookie voltou
    expect(cookieFrom(res)).toBe(s.token);
    expect(res.logs).toContainEqual(
      expect.objectContaining({ msg: 'request', userId: acolhedor.id, orgId: acolhedor.organizationId }),
    );
  });

  it('POST com corpo leva Origin e Content-Type por padrão', async () => {
    const res = await call('POST', '/api/auth/login', { body: { email: 'a@b.c', password: 'x' } });
    expect([403, 415]).not.toContain(res.status);
    const noType = await call('POST', '/api/auth/login', { body: '{}', headers: { 'content-type': 'text/plain' } });
    expect(noType.status).toBe(415);
  });
});
