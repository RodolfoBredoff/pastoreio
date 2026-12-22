// Convite e redefinição de senha pelo handler da Lambda, contra o PGlite com as migrations reais
// (Req. 3.4, 3.5, 3.6, 3.8, 4.8). O SES não é chamado: `useMailbox` troca o mailer e guarda as
// mensagens, e o token dos testes sai do link do e-mail, como o portal o receberia.
import { INVITE_TTL_MS, RESET_TTL_MS } from '@visitantes/shared/auth/tokens';
import { describe, expect, it } from 'vitest';
import { hashAuthToken, issueAuthToken } from '../auth/auth-tokens.ts';
import { issueInvite, sendInviteEmail } from '../auth/invite.ts';
import { verifyPassword } from '../auth/password.ts';
import { hashSessionToken } from '../auth/session.ts';
import { withTx } from '../db/retry.ts';
import { call, TEST_SECRETS, useApi, type CallResult } from '../test/call.ts';
import { createOrg, createSession, createUser, TEST_PASSWORD, type UserRow } from '../test/factories.ts';
import { linkToken, useMailbox } from '../test/mail.ts';

const t = useApi();
const mailbox = useMailbox();

const MIN = 60_000;
const T0 = Date.parse('2026-12-22T15:00:00Z');
const PORTAL = 'https://visitantes.skillia.click';
const NEW_PASSWORD = 'senha-nova-do-convite';
const INVITE_GONE = { error: 'Este link não é mais válido. Peça um novo convite.' };
const RESET_GONE = { error: 'Este link não é mais válido. Peça uma nova redefinição.' };
const COOKIE = /^__Host-vs=([A-Za-z0-9_-]{43}); Path=\/; Max-Age=604800; HttpOnly; Secure; SameSite=Strict$/;
const CLEARED_COOKIE = '__Host-vs=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict';

type Me = { user: { id: string; name: string; email: string; role: string }; organization: { id: string; name: string } };

const at = (now: number) => ({ deps: { now: () => now } });
const acceptInvite = (body: unknown, now: number) => call<Me>('POST', '/api/auth/accept-invite', { body, ...at(now) });
const forgot = (email: string, now: number) => call('POST', '/api/auth/forgot', { body: { email }, ...at(now) });
const reset = (body: unknown, now: number) => call('POST', '/api/auth/reset', { body, ...at(now) });
const login = (email: string, password: string, now: number) =>
  call<Me>('POST', '/api/auth/login', { body: { email, password }, ...at(now) });

/** Convite emitido como a tarefa 9.1 fará: token na transação (como `app_user`) e e-mail depois. */
async function invite(user: UserRow, org: { name: string }, now = T0, inviterName: string | null = 'Marta Gestora') {
  const issued = await withTx(t().db, (tx) => issueInvite(tx, { userId: user.id, now }));
  await sendInviteEmail({ to: user.email, name: user.name, inviterName, organizationName: org.name, token: issued.token });
  return issued.token;
}

async function userRow(id: string) {
  const { rows } = await t().admin.query<{ status: string; password_hash: string | null }>(
    'SELECT status, password_hash FROM users WHERE id = $1',
    [id],
  );
  return rows[0];
}

async function tokensOf(userId: string) {
  const { rows } = await t().admin.query<{ kind: string; token_hash: string; created_at: Date; expires_at: Date; used_at: Date | null }>(
    'SELECT kind, token_hash, created_at, expires_at, used_at FROM auth_tokens WHERE user_id = $1 ORDER BY created_at',
    [userId],
  );
  return rows;
}

async function sessionsOf(userId: string) {
  const { rows } = await t().admin.query<{ id: string; token_hash: string; revoked_at: Date | null }>(
    'SELECT id, token_hash, revoked_at FROM sessions WHERE user_id = $1 ORDER BY created_at',
    [userId],
  );
  return rows;
}

function expectNoSecretsInLogs(results: CallResult[], ...secrets: string[]) {
  const text = JSON.stringify(results.map((r) => r.logs));
  for (const secret of secrets) expect(text).not.toContain(secret);
}

describe('POST /api/auth/accept-invite', () => {
  it('com o token do e-mail grava a senha, ativa a conta, abre a sessão e devolve o corpo do /api/me', async () => {
    const org = await createOrg(t().admin, { name: 'Igreja da Paz' });
    const user = await createUser(t().admin, { org, role: 'gestor', status: 'invited', name: 'Ana Souza', email: 'Ana@Paz.org' });
    const token = await invite(user, org);

    // E-mail: para o convidado, com o link no fragmento e os dados do convite
    expect(mailbox.messages).toHaveLength(1);
    const mail = mailbox.messages[0]!;
    expect(mail.to).toBe('Ana@Paz.org');
    expect(mail.subject).toContain('Igreja da Paz');
    expect(mail.text).toContain(`${PORTAL}/convite#t=${token}`);
    expect(mail.html).toContain(`${PORTAL}/convite#t=${token}`);
    expect(mail.text).toContain('Marta Gestora');
    expect(mail.text).toContain('7 dias');
    expect(linkToken(mail.text, '/convite')).toBe(token);
    // O banco guarda só o hash, com o prazo de 7 dias
    expect(await tokensOf(user.id)).toEqual([
      { kind: 'invite', token_hash: hashAuthToken(token), created_at: new Date(T0), expires_at: new Date(T0 + INVITE_TTL_MS), used_at: null },
    ]);

    const now = T0 + 5 * MIN;
    const res = await acceptInvite({ token, password: NEW_PASSWORD }, now);
    expect(res.status).toBe(200);
    const me = { user: { id: user.id, name: 'Ana Souza', email: 'Ana@Paz.org', role: 'gestor' }, organization: { id: org.id, name: 'Igreja da Paz' } };
    expect(res.json).toEqual(me);
    expect(res.cookies).toHaveLength(1);
    const sessionToken = COOKIE.exec(res.cookies[0] ?? '')?.[1];
    expect(sessionToken).toBeDefined();

    const stored = await userRow(user.id);
    expect(stored?.status).toBe('active');
    expect(await verifyPassword(NEW_PASSWORD, stored?.password_hash)).toBe(true);
    expect((await tokensOf(user.id)).map((r) => r.used_at)).toEqual([new Date(now)]);
    expect((await sessionsOf(user.id)).map((s) => s.token_hash)).toEqual([hashSessionToken(sessionToken!, TEST_SECRETS.sessionPepper)]);

    // A sessão vale, e a senha nova entra pelo login
    const meRes = await call<Me>('GET', '/api/me', { session: sessionToken!, ...at(now + 1) });
    expect([meRes.status, meRes.json]).toEqual([200, me]);
    const loginRes = await login('ana@paz.org', NEW_PASSWORD, now + 2);
    expect(loginRes.status).toBe(200);

    expectNoSecretsInLogs([res, meRes, loginRes], token, NEW_PASSWORD, sessionToken!, 'Ana@Paz.org');
  });

  it('token já usado responde 410 e não troca a senha de novo', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org, status: 'invited' });
    const token = await invite(user, org);
    expect((await acceptInvite({ token, password: NEW_PASSWORD }, T0 + MIN)).status).toBe(200);
    const hashAfter = (await userRow(user.id))?.password_hash;

    const again = await acceptInvite({ token, password: 'outra-senha-qualquer' }, T0 + 2 * MIN);
    expect([again.status, again.json, again.cookies]).toEqual([410, INVITE_GONE, []]);
    expect((await userRow(user.id))?.password_hash).toBe(hashAfter);
    expect(await sessionsOf(user.id)).toHaveLength(1);
  });

  it('vale até exatamente 7 dias; com 7 dias + 1 ms responde 410', async () => {
    const org = await createOrg(t().admin);
    const late = await createUser(t().admin, { org, status: 'invited' });
    const onTime = await createUser(t().admin, { org, status: 'invited' });
    const lateToken = await invite(late, org);
    const onTimeToken = await invite(onTime, org);

    const expired = await acceptInvite({ token: lateToken, password: NEW_PASSWORD }, T0 + INVITE_TTL_MS + 1);
    expect([expired.status, expired.json, expired.cookies]).toEqual([410, INVITE_GONE, []]);
    expect(await userRow(late.id)).toEqual({ status: 'invited', password_hash: null });
    expect((await tokensOf(late.id)).map((r) => r.used_at)).toEqual([null]);

    expect((await acceptInvite({ token: onTimeToken, password: NEW_PASSWORD }, T0 + INVITE_TTL_MS)).status).toBe(200);
  });

  it('um convite novo invalida o anterior (Req. 4.8)', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org, status: 'invited' });
    const first = await invite(user, org, T0);
    const second = await invite(user, org, T0 + MIN);
    expect(first).not.toBe(second);
    expect((await tokensOf(user.id)).map((r) => r.token_hash)).toEqual([hashAuthToken(second)]);

    const old = await acceptInvite({ token: first, password: NEW_PASSWORD }, T0 + 2 * MIN);
    expect([old.status, old.json]).toEqual([410, INVITE_GONE]);
    expect((await acceptInvite({ token: second, password: NEW_PASSWORD }, T0 + 3 * MIN)).status).toBe(200);
  });

  it('token desconhecido, de redefinição ou de convidado desativado responde 410; fora do formato, 422', async () => {
    const org = await createOrg(t().admin);
    const active = await createUser(t().admin, { org });
    const resetToken = (await withTx(t().db, (tx) => issueAuthToken(tx, { userId: active.id, kind: 'reset', now: T0 }))).token;
    const blocked = await createUser(t().admin, { org, status: 'invited' });
    const blockedToken = await invite(blocked, org);
    await t().admin.query("UPDATE users SET status = 'deactivated' WHERE id = $1", [blocked.id]);

    const unknown = Buffer.alloc(32, 7).toString('base64url');
    for (const token of [unknown, resetToken, blockedToken]) {
      const res = await acceptInvite({ token, password: NEW_PASSWORD }, T0 + MIN);
      expect([res.status, res.json, res.cookies]).toEqual([410, INVITE_GONE, []]);
    }
    expect(await userRow(blocked.id)).toEqual({ status: 'deactivated', password_hash: null });
    expect((await tokensOf(active.id)).map((r) => r.used_at)).toEqual([null]);

    const malformed = await acceptInvite({ token: 'abc', password: NEW_PASSWORD }, T0 + MIN);
    expect([malformed.status, malformed.json]).toEqual([422, { error: 'Link inválido ou incompleto', field: 'token' }]);
  });

  it('senha com 7 caracteres responde 422 e o convite continua valendo; com 8, aceita', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org, status: 'invited' });
    const token = await invite(user, org);

    const weak = await acceptInvite({ token, password: '1234567' }, T0 + MIN);
    expect([weak.status, weak.json]).toEqual([422, { error: 'Senha deve ter pelo menos 8 caracteres', field: 'password' }]);
    // U+0000 nunca entra numa senha (auth/password.ts)
    const nul = await acceptInvite({ token, password: 'senha-secreta\u0000' }, T0 + MIN);
    expect([nul.status, nul.json]).toEqual([422, { error: 'Senha contém um caractere inválido', field: 'password' }]);
    expect((await tokensOf(user.id)).map((r) => r.used_at)).toEqual([null]);

    expect((await acceptInvite({ token, password: '12345678' }, T0 + 2 * MIN)).status).toBe(200);
  });

  it('dois aceites simultâneos com o mesmo token: só um vale', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org, status: 'invited' });
    const token = await invite(user, org);

    const results = await Promise.all([
      acceptInvite({ token, password: 'primeira-senha-1' }, T0 + MIN),
      acceptInvite({ token, password: 'segunda-senha-2' }, T0 + MIN),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
    expect(await sessionsOf(user.id)).toHaveLength(1);
    const winner = results.findIndex((r) => r.status === 200);
    const password = winner === 0 ? 'primeira-senha-1' : 'segunda-senha-2';
    expect(await verifyPassword(password, (await userRow(user.id))?.password_hash)).toBe(true);
  });
});

describe('POST /api/auth/forgot e POST /api/auth/reset', () => {
  it('forgot responde sempre 202 {} e só manda e-mail para a conta ativa', async () => {
    const org = await createOrg(t().admin);
    const active = await createUser(t().admin, { org, name: 'Bruno Lima', email: 'bruno@teste.local' });
    const invited = await createUser(t().admin, { org, status: 'invited' });
    const deactivated = await createUser(t().admin, { org, status: 'deactivated' });

    const responses: CallResult[] = [];
    for (const email of ['  BRUNO@teste.local ', 'ninguem@teste.local', 'bruno\u0000@teste.local', invited.email, deactivated.email]) {
      const res = await forgot(email, T0);
      expect([res.status, res.body, res.cookies], email).toEqual([202, '{}', []]);
      responses.push(res);
    }

    expect(mailbox.messages).toHaveLength(1);
    const mail = mailbox.messages[0]!;
    expect(mail.to).toBe('bruno@teste.local');
    expect(mail.text).toContain('Bruno Lima');
    expect(mail.text).toContain('1 hora');
    expect(mail.text).toContain('Se não foi você, ignore este e-mail');
    const token = linkToken(mail.text, '/redefinir-senha');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mail.text).toContain(`${PORTAL}/redefinir-senha#t=${token}`);

    expect(await tokensOf(active.id)).toEqual([
      { kind: 'reset', token_hash: hashAuthToken(token!), created_at: new Date(T0), expires_at: new Date(T0 + RESET_TTL_MS), used_at: null },
    ]);
    expect(await tokensOf(invited.id)).toEqual([]);
    expect(await tokensOf(deactivated.id)).toEqual([]);
    expectNoSecretsInLogs(responses, token!, 'bruno@teste.local', 'BRUNO', 'ninguem@teste.local');
  });

  it('reset grava a senha nova, revoga as sessões, apaga o cookie e o link só vale uma vez', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    const s1 = await createSession(t().admin, user, { lastSeenAt: new Date(T0 - MIN) });
    const s2 = await createSession(t().admin, user, { lastSeenAt: new Date(T0 - 2 * MIN) });
    const asked = await forgot(user.email, T0);
    const token = linkToken(mailbox.messages[0]!.text, '/redefinir-senha')!;

    const now = T0 + 10 * MIN;
    const res = await reset({ token, password: 'minha-senha-nova' }, now);
    expect([res.status, res.body, res.cookies]).toEqual([204, '', [CLEARED_COOKIE]]);

    expect((await sessionsOf(user.id)).map((s) => s.revoked_at)).toEqual([new Date(now), new Date(now)]);
    for (const s of [s1, s2]) expect((await call('GET', '/api/me', { session: s, ...at(now + 1) })).status).toBe(401);
    expect((await tokensOf(user.id)).map((r) => r.used_at)).toEqual([new Date(now)]);
    expect((await login(user.email, TEST_PASSWORD, now + 2)).status).toBe(401);
    expect((await login(user.email, 'minha-senha-nova', now + 3)).status).toBe(200);

    const again = await reset({ token, password: 'mais-uma-senha-nova' }, now + 4);
    expect([again.status, again.json]).toEqual([410, RESET_GONE]);
    expect(await verifyPassword('minha-senha-nova', (await userRow(user.id))?.password_hash)).toBe(true);
    expectNoSecretsInLogs([asked, res, again], token, 'minha-senha-nova', user.email);
  });

  it('o link vale até exatamente 1 hora; com 1 hora + 1 ms responde 410 sem trocar a senha', async () => {
    const org = await createOrg(t().admin);
    const late = await createUser(t().admin, { org });
    const onTime = await createUser(t().admin, { org });
    await forgot(late.email, T0);
    await forgot(onTime.email, T0);
    const [lateToken, onTimeToken] = mailbox.messages.map((m) => linkToken(m.text, '/redefinir-senha')!);

    const expired = await reset({ token: lateToken, password: 'minha-senha-nova' }, T0 + RESET_TTL_MS + 1);
    expect([expired.status, expired.json]).toEqual([410, RESET_GONE]);
    expect((await userRow(late.id))?.password_hash).toBe(late.passwordHash);

    expect((await reset({ token: onTimeToken, password: 'minha-senha-nova' }, T0 + RESET_TTL_MS)).status).toBe(204);
  });

  it('um pedido novo invalida o link anterior; convite e conta desativada não servem para redefinir', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    await forgot(user.email, T0);
    await forgot(user.email, T0 + MIN);
    const [first, second] = mailbox.messages.map((m) => linkToken(m.text, '/redefinir-senha')!);
    expect((await reset({ token: first, password: 'minha-senha-nova' }, T0 + 2 * MIN)).json).toEqual(RESET_GONE);

    // Convite usado na rota de redefinição: tipo errado
    const invited = await createUser(t().admin, { org, status: 'invited' });
    const inviteToken = await invite(invited, org);
    expect((await reset({ token: inviteToken, password: 'minha-senha-nova' }, T0 + 2 * MIN)).json).toEqual(RESET_GONE);

    // Desativado depois de pedir: o link deixa de valer
    await t().admin.query("UPDATE users SET status = 'deactivated' WHERE id = $1", [user.id]);
    const res = await reset({ token: second, password: 'minha-senha-nova' }, T0 + 3 * MIN);
    expect([res.status, res.json]).toEqual([410, RESET_GONE]);
    expect((await userRow(user.id))?.password_hash).toBe(user.passwordHash);
  });

  it('senha fraca no reset responde 422 e o link continua valendo', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org });
    await forgot(user.email, T0);
    const token = linkToken(mailbox.messages[0]!.text, '/redefinir-senha')!;
    const weak = await reset({ token, password: 'curta' }, T0 + MIN);
    expect([weak.status, weak.json]).toEqual([422, { error: 'Senha deve ter pelo menos 8 caracteres', field: 'password' }]);
    const nul = await reset({ token, password: '\u0000'.repeat(8) }, T0 + MIN);
    expect([nul.status, nul.json]).toEqual([422, { error: 'Senha contém um caractere inválido', field: 'password' }]);
    expect((await reset({ token, password: 'agora-sim-123' }, T0 + 2 * MIN)).status).toBe(204);
  });

  it('falha no SES: forgot ainda responde 202 {} e o log não tem token, link nem e-mail', async () => {
    const org = await createOrg(t().admin);
    const user = await createUser(t().admin, { org, email: 'carla@teste.local' });
    mailbox.failWith(new Error('MessageRejected: Email address is not verified: carla@teste.local'));

    const res = await forgot(user.email, T0);
    expect([res.status, res.body]).toEqual([202, '{}']);
    expect(mailbox.messages).toEqual([]);
    const warn = res.logs.find((l) => l.level === 'warn');
    expect(warn?.msg).toBe('forgot: o e-mail de redefinição não foi enviado');
    const text = JSON.stringify(res.logs);
    expect(text).not.toContain('carla@teste.local');
    expect(text).not.toContain('#t=');
    expect(text).not.toContain('redefinir-senha');
  });
});

describe('sendInviteEmail', () => {
  it('sem quem convidou (CLI create-org) o texto não cita ninguém; falha do SES vira MailSendError', async () => {
    const org = await createOrg(t().admin, { name: 'Comunidade Esperança' });
    const user = await createUser(t().admin, { org, role: 'gestor', status: 'invited' });
    await invite(user, org, T0, null);
    expect(mailbox.messages[0]?.text).toContain('Você recebeu um convite para usar o Visitantes na organização Comunidade Esperança.');

    mailbox.failWith(new Error('SES fora do ar'));
    const issued = await withTx(t().db, (tx) => issueInvite(tx, { userId: user.id, now: T0 + MIN }));
    const sending = sendInviteEmail({ to: user.email, name: user.name, inviterName: null, organizationName: org.name, token: issued.token });
    await expect(sending).rejects.toMatchObject({ name: 'MailSendError', message: 'mail: o e-mail não foi enviado' });
  });
});
