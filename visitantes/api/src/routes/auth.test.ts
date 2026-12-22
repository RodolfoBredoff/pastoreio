// Login, logout e `GET /api/me` pelo handler da Lambda, contra o PGlite com as migrations reais
// (Req. 3.1, 3.2, 3.3, 3.9, 3.10).
//
// `verifyPassword` e `verifyAgainstDummy` continuam sendo as funções de auth/password.ts; o vi.mock só
// as embrulha em espiões, para conferir quantas vezes a senha foi conferida em cada caminho.
import { THROTTLE_BLOCK_MS, THROTTLE_WINDOW_MS } from '@visitantes/shared/auth/throttle';
import { SESSION_IDLE_TIMEOUT_MS } from '@visitantes/shared/auth/tokens';
import { emailKey } from '@visitantes/shared/email';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyAgainstDummy, verifyPassword } from '../auth/password.ts';
import { hashSessionToken } from '../auth/session.ts';
import { throttleKey } from '../repos/login-throttle.ts';
import { call, cookieFrom, TEST_SECRETS, useApi, type CallResult } from '../test/call.ts';
import { createOrg, createSession, createUser, TEST_PASSWORD, type UserRow } from '../test/factories.ts';

vi.mock(import('../auth/password.ts'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword), verifyAgainstDummy: vi.fn(actual.verifyAgainstDummy) };
});

const t = useApi();

const MIN = 60_000;
/** Relógio do handler, fixo em cada chamada. */
const T0 = Date.parse('2026-12-22T15:00:00Z');
const GENERIC_401 = { error: 'E-mail ou senha inválidos' };
const BLOCKED_429 = { error: 'Muitas tentativas. Tente novamente em 15 minutos.' };
const SESSION_EXPIRED = { error: 'Sua sessão expirou. Entre novamente.' };
const COOKIE = /^__Host-vs=([A-Za-z0-9_-]{43}); Path=\/; Max-Age=604800; HttpOnly; Secure; SameSite=Strict$/;
const CLEARED_COOKIE = '__Host-vs=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict';

type Me = { user: { id: string; name: string; email: string; role: string }; organization: { id: string; name: string } };

const at = (now: number) => ({ deps: { now: () => now } });
const login = (email: string, password: string, now = T0) =>
  call<Me>('POST', '/api/auth/login', { body: { email, password }, ...at(now) });
const getMe = (session: { token: string } | string, now = T0) => call<Me>('GET', '/api/me', { session, ...at(now) });

const spies = { verify: vi.mocked(verifyPassword), dummy: vi.mocked(verifyAgainstDummy) };
beforeEach(() => {
  spies.verify.mockClear();
  spies.dummy.mockClear();
});

async function sessionsOf(userId: string) {
  const { rows } = await t().admin.query<{ token_hash: string; created_at: Date; last_seen_at: Date; revoked_at: Date | null }>(
    'SELECT token_hash, created_at, last_seen_at, revoked_at FROM sessions WHERE user_id = $1',
    [userId],
  );
  return rows;
}

async function throttleRow(email: string) {
  const { rows } = await t().admin.query<{ failures: number[]; blocked_until: Date | null }>(
    'SELECT failures, blocked_until FROM login_throttle WHERE email_key = $1',
    [throttleKey(emailKey(email))],
  );
  return rows[0] ?? null;
}

function expectMe(body: unknown, user: UserRow, org: { id: string; name: string }) {
  expect(body).toEqual({
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
    organization: { id: org.id, name: org.name },
  });
}

function expectNoSecretsInLogs(res: CallResult, ...secrets: string[]) {
  const text = JSON.stringify(res.logs);
  for (const secret of secrets) expect(text).not.toContain(secret);
}

describe('POST /api/auth/login', () => {
  it('com e-mail e senha certos abre a sessão, manda o cookie __Host-vs e devolve o corpo do /api/me', async () => {
    const org = await createOrg(t().admin, { name: 'Igreja da Paz' });
    const user = await createUser(t().admin, { org, role: 'gestor', email: 'Ana@Igreja.org' });

    // Maiúsculas e espaços diferentes: o mesmo e-mail pelo emailKey
    const res = await login('  ANA@igreja.org ', TEST_PASSWORD);
    expect(res.status).toBe(200);
    expectMe(res.json, user, org);
    expect(res.cookies).toHaveLength(1);
    const token = COOKIE.exec(res.cookies[0] ?? '')?.[1];
    expect(token).toBeDefined();

    // O banco guarda só o hash do token com o pepper
    expect(await sessionsOf(user.id)).toEqual([
      { token_hash: hashSessionToken(token!, TEST_SECRETS.sessionPepper), created_at: new Date(T0), last_seen_at: new Date(T0), revoked_at: null },
    ]);
    // O cookie vale nas rotas autenticadas
    const me = await getMe(token!);
    expect(me.status).toBe(200);
    expectMe(me.json, user, org);
    expect(await throttleRow(user.email)).toBeNull();
    expectNoSecretsInLogs(res, TEST_PASSWORD, 'ANA@igreja.org', user.email, user.emailKey, token!);
  });

  it('refaz com o custo de produção o hash gravado com outro custo (as fábricas usam N=2^10)', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    expect(user.passwordHash).toMatch(/^scrypt\$10\$/);
    expect((await login(user.email, TEST_PASSWORD)).status).toBe(200);
    const { rows } = await t().admin.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    const upgraded = rows[0]!.password_hash;
    expect(upgraded).toMatch(/^scrypt\$15\$8\$1\$/);
    expect(await verifyPassword(TEST_PASSWORD, upgraded)).toBe(true);
    // Com o custo certo, um novo login não regrava o hash
    expect((await login(user.email, TEST_PASSWORD)).status).toBe(200);
    expect((await t().admin.query('SELECT password_hash FROM users WHERE id = $1', [user.id])).rows).toEqual([
      { password_hash: upgraded },
    ]);
  });

  it('senha errada, e-mail desconhecido, desativado e convidado recebem a mesma resposta, com um scrypt cada', async () => {
    const org = await createOrg(t().admin);
    const active = await createUser(t().admin, { org });
    const deactivated = await createUser(t().admin, { org, status: 'deactivated' });
    const invited = await createUser(t().admin, { org, status: 'invited' });
    const other = await createUser(t().admin, { org });
    const attempts: [string, string, string, 'verify' | 'dummy'][] = [
      ['senha errada', active.email, 'outra-senha-123', 'verify'],
      ['e-mail desconhecido', 'ninguem@teste.local', TEST_PASSWORD, 'dummy'],
      ['desativado com a senha certa', deactivated.email, TEST_PASSWORD, 'verify'],
      ['convidado sem senha', invited.email, TEST_PASSWORD, 'verify'],
      // U+0000: recusado sem procurar o usuário, pelo caminho do e-mail desconhecido
      ['e-mail com NUL', 'a\u0000b@teste.local', TEST_PASSWORD, 'dummy'],
      ['senha certa com NUL no fim', other.email.toUpperCase(), `${TEST_PASSWORD}\u0000`, 'dummy'],
    ];
    for (const [label, email, password, check] of attempts) {
      spies.verify.mockClear();
      spies.dummy.mockClear();
      const res = await login(email, password);
      expect([res.status, res.body], label).toEqual([401, JSON.stringify(GENERIC_401)]);
      expect(res.cookies, label).toEqual([]);
      expect([spies.verify.mock.calls.length, spies.dummy.mock.calls.length], label).toEqual(check === 'verify' ? [1, 0] : [0, 1]);
      // Cada uma conta uma falha para o e-mail
      expect((await throttleRow(email))?.failures, label).toEqual([T0]);
      expectNoSecretsInLogs(res, password, email);
    }
    expect((await t().admin.query('SELECT count(*)::int AS n FROM sessions')).rows).toEqual([{ n: 0 }]);
  });

  it('depois de 5 falhas em 15 min, a 6ª tentativa recebe 429 sem conferir a senha, até o bloqueio acabar', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    const fifth = T0 + 14 * MIN;
    for (const now of [T0, T0 + MIN, T0 + 2 * MIN, T0 + 3 * MIN, fifth]) {
      const res = await login(user.email, 'senha-errada-1', now);
      expect([res.status, res.json]).toEqual([401, GENERIC_401]);
    }
    const blocked = { failures: [T0, T0 + MIN, T0 + 2 * MIN, T0 + 3 * MIN, fifth], blocked_until: new Date(fifth + THROTTLE_BLOCK_MS) };
    expect(await throttleRow(user.email)).toEqual(blocked);

    // Bloqueado: nem a senha certa entra, a senha não é conferida e a tentativa não é registrada
    spies.verify.mockClear();
    spies.dummy.mockClear();
    for (const [password, now] of [[TEST_PASSWORD, fifth + 1], ['senha-errada-1', fifth + THROTTLE_BLOCK_MS - 1]] as const) {
      const res = await login(user.email, password, now);
      expect([res.status, res.json, res.cookies]).toEqual([429, BLOCKED_429, []]);
    }
    expect(spies.verify).not.toHaveBeenCalled();
    expect(spies.dummy).not.toHaveBeenCalled();
    expect(await throttleRow(user.email)).toEqual(blocked);
    expect(await sessionsOf(user.id)).toEqual([]);

    // 15 min depois da 5ª falha o bloqueio acaba; o sucesso apaga a linha
    expect((await login(user.email, TEST_PASSWORD, fifth + THROTTLE_BLOCK_MS)).status).toBe(200);
    expect(await throttleRow(user.email)).toBeNull();
  });

  it('e-mail desconhecido também é bloqueado, com a mesma resposta 429', async () => {
    for (let i = 0; i < 5; i++) expect((await login('Fantasma@Teste.local', 'x', T0 + i)).status).toBe(401);
    // Outra grafia do mesmo e-mail cai na mesma linha
    const res = await login(' fantasma@teste.LOCAL', 'x', T0 + 5);
    expect([res.status, res.json]).toEqual([429, BLOCKED_429]);
  });

  it('falhas que saíram da janela de 15 min não bloqueiam', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    for (const now of [T0, T0 + MIN, T0 + 2 * MIN, T0 + 3 * MIN]) await login(user.email, 'senha-errada-1', now);
    // A 5ª falha vem quando a 1ª já tem exatamente 15 min: só 4 contam
    expect((await login(user.email, 'senha-errada-1', T0 + THROTTLE_WINDOW_MS)).status).toBe(401);
    expect((await throttleRow(user.email))?.blocked_until).toBeNull();
    expect((await login(user.email, TEST_PASSWORD, T0 + THROTTLE_WINDOW_MS + 1)).status).toBe(200);
  });

  it('um login com sucesso zera o contador de falhas', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    let now = T0;
    for (let i = 0; i < 4; i++) expect((await login(user.email, 'senha-errada-1', (now += 1000))).status).toBe(401);
    expect((await login(user.email, TEST_PASSWORD, (now += 1000))).status).toBe(200);
    expect(await throttleRow(user.email)).toBeNull();
    // Sem o zero, a 1ª falha daqui seria a 5ª e bloquearia
    for (let i = 0; i < 4; i++) expect((await login(user.email, 'senha-errada-1', (now += 1000))).status).toBe(401);
    expect((await login(user.email, TEST_PASSWORD, (now += 1000))).status).toBe(200);
  });

  it('corpo sem e-mail ou senha responde 422 sem contar tentativa', async () => {
    const res = await call('POST', '/api/auth/login', { body: { email: 'ana@teste.local' }, ...at(T0) });
    expect([res.status, res.json]).toEqual([422, { error: 'Informe a senha', field: 'password' }]);
    expect(await throttleRow('ana@teste.local')).toBeNull();
  });
});

describe('POST /api/auth/logout', () => {
  it('revoga a sessão atual, apaga o cookie e a sessão deixa de valer', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    const other = await createSession(t().admin, user, { lastSeenAt: new Date(T0 - MIN) });
    const s = await createSession(t().admin, user, { lastSeenAt: new Date(T0 - MIN) });

    const res = await call('POST', '/api/auth/logout', { session: s, ...at(T0) });
    expect(res.status).toBe(204);
    expect(res.body).toBe('');
    expect(res.cookies).toEqual([CLEARED_COOKIE]);
    const revokedAt = async (id: string) =>
      (await t().admin.query('SELECT revoked_at FROM sessions WHERE id = $1', [id])).rows[0]?.['revoked_at'];
    expect(await revokedAt(s.id)).toEqual(new Date(T0));
    expect(await revokedAt(other.id)).toBeNull();

    expect((await getMe(s, T0 + 1)).json).toEqual(SESSION_EXPIRED);
    expect((await getMe(other, T0 + 1)).status).toBe(200);
    // De novo com a sessão já revogada: 401 do pipeline
    expect((await call('POST', '/api/auth/logout', { session: s, ...at(T0 + 2) })).status).toBe(401);
  });

  it('sem sessão responde 401', async () => {
    const res = await call('POST', '/api/auth/logout', at(T0));
    expect([res.status, res.json]).toEqual([401, SESSION_EXPIRED]);
  });
});

describe('GET /api/me', () => {
  it('devolve usuário, perfil e organização para Gestor e Acolhedor', async () => {
    const org = await createOrg(t().admin, { name: 'Comunidade Esperança' });
    for (const role of ['gestor', 'acolhedor'] as const) {
      const user = await createUser(t().admin, { org, role, name: `Pessoa ${role}`, email: `${role}@Esperanca.org` });
      const res = await getMe(await createSession(t().admin, user, { lastSeenAt: new Date(T0 - MIN) }));
      expect(res.status).toBe(200);
      expectMe(res.json, user, org);
    }
  });

  it('sessão com mais de 7 dias sem atividade responde 401', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    const s = await createSession(t().admin, user, { lastSeenAt: new Date(T0 - SESSION_IDLE_TIMEOUT_MS - 1) });
    const res = await getMe(s);
    expect([res.status, res.json, res.cookies]).toEqual([401, SESSION_EXPIRED, []]);
  });

  it('usuário desativado com sessão aberta recebe 401', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    const s = await createSession(t().admin, user, { lastSeenAt: new Date(T0 - MIN) });
    expect((await getMe(s)).status).toBe(200);
    await t().admin.query("UPDATE users SET status = 'deactivated' WHERE id = $1", [user.id]);
    expect((await getMe(s, T0 + 1)).status).toBe(401);
  });

  it('atualiza last_seen_at e renova o cookie só depois de 10 min sem atualizar', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    const recent = await createSession(t().admin, user, { lastSeenAt: new Date(T0 - 5 * MIN) });
    const stale = await createSession(t().admin, user, { lastSeenAt: new Date(T0 - 11 * MIN) });

    const fresh = await getMe(recent);
    expect(fresh.status).toBe(200);
    expect(fresh.cookies).toEqual([]);

    const renewed = await getMe(stale);
    expect(renewed.status).toBe(200);
    expect(cookieFrom(renewed)).toBe(stale.token);
    expect(renewed.cookies[0]).toMatch(COOKIE);

    const { rows } = await t().admin.query<{ id: string; last_seen_at: Date }>('SELECT id, last_seen_at FROM sessions');
    const lastSeen = new Map(rows.map((r) => [r.id, r.last_seen_at.getTime()]));
    expect(lastSeen.get(recent.id)).toBe(T0 - 5 * MIN);
    expect(lastSeen.get(stale.id)).toBe(T0);
  });
});
