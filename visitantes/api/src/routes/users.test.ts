// `/api/users` pelo handler da Lambda, contra o PGlite com as migrations reais (Req. 4.1–4.8, 6.8).
// O SES não é chamado: `useMailbox` guarda as mensagens, e o token sai do link do e-mail.
import { describe, expect, it } from 'vitest';
import { issueAuthToken } from '../auth/auth-tokens.ts';
import { setDb, type Db, type QueryResult, type Row } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { takeWithinBytes } from '../repos/users.ts';
import { call, useApi } from '../test/call.ts';
import { createOrg, createSession, createUser, seedOrg, TEST_PASSWORD } from '../test/factories.ts';
import { linkToken, useMailbox } from '../test/mail.ts';
import { nextStatus, type UserBody } from './users.ts';

const t = useApi();
const mailbox = useMailbox();

const GESTOR_REQUIRED = { error: 'A organização precisa de pelo menos um gestor ativo.' };
const FORBIDDEN = { error: 'Você não tem permissão para executar esta ação.' };
const NOT_FOUND = { error: 'Não encontrado' };
const SESSION_EXPIRED = { error: 'Sua sessão expirou. Entre novamente.' };
const INVITE_GONE = { error: 'Este link não é mais válido. Peça um novo convite.' };
const USER_KEYS = ['created_at', 'email', 'id', 'last_seen_at', 'name', 'phone', 'role', 'status'];

type Session = { token: string };
const list = (session: Session) => call<{ users: UserBody[] }>('GET', '/api/users', { session });
const create = (session: Session, body: unknown) => call<{ user: UserBody; error?: string }>('POST', '/api/users', { session, body });
const patch = (session: Session, id: string, body: unknown) => call<{ user: UserBody }>('PATCH', `/api/users/${id}`, { session, body });
const remove = (session: Session, id: string) => call('DELETE', `/api/users/${id}`, { session });
const resend = (session: Session, id: string) => call('POST', `/api/users/${id}/invite`, { session });
const me = (session: Session) => call('GET', '/api/me', { session });
const acceptInvite = (token: string) =>
  call('POST', '/api/auth/accept-invite', { body: { token, password: 'senha-nova-123' } });

async function userRow(id: string) {
  const { rows } = await t().admin.query<{ role: string; status: string; name: string; email_key: string; password_hash: string | null }>(
    'SELECT role, status, name, email_key, password_hash FROM users WHERE id = $1',
    [id],
  );
  return rows[0];
}

async function count(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await t().admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params);
  return rows[0]?.n ?? -1;
}

/** Token do último e-mail de convite. */
function lastInviteToken(): string {
  const mail = mailbox.messages.at(-1);
  const token = mail === undefined ? undefined : linkToken(mail.text, '/convite');
  if (token === undefined) throw new Error('nenhum convite na caixa');
  return token;
}

/** `Db` que repassa ao do teste e guarda o texto de cada consulta. `onQuery` pode interceptar. */
function spyDb(
  base: Db,
  queries: string[],
  /** Roda antes de cada consulta; `run` usa a mesma conexão, sem passar pelo espião. */
  onQuery?: (text: string, run: (text: string, params?: unknown[]) => Promise<unknown>) => Promise<void>,
): Db {
  return {
    async connect() {
      const conn = await base.connect();
      const run = (text: string, params?: unknown[]) => conn.query(text, params);
      return {
        async query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
          queries.push(text);
          await onQuery?.(text, run);
          return conn.query<R>(text, params);
        },
        release: (destroy?: boolean) => conn.release(destroy),
      };
    },
  };
}

async function withDb<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  setDb(db);
  try {
    return await fn();
  } finally {
    setDb(t().db);
  }
}

describe('GET /api/users', () => {
  it('lista os usuários da organização com os campos públicos, sem hash de senha nem token', async () => {
    const a = await seedOrg(t().admin);
    await seedOrg(t().admin); // outra organização
    const invited = await createUser(t().admin, { org: a.org, status: 'invited', name: 'Bruno Convidado' });
    const session = await createSession(t().admin, a.gestor);
    const seen = new Date(Date.now() - 3_600_000);
    await createSession(t().admin, a.acolhedor, { lastSeenAt: new Date(Date.now() - 86_400_000) });
    await createSession(t().admin, a.acolhedor, { lastSeenAt: seen });

    const res = await list(session);
    expect(res.status).toBe(200);
    const users = res.json.users;
    expect(users.map((u) => u.id).sort()).toEqual([a.gestor.id, a.acolhedor.id, invited.id].sort());
    for (const u of users) expect(Object.keys(u).sort()).toEqual(USER_KEYS);
    const acolhedor = users.find((u) => u.id === a.acolhedor.id);
    expect(acolhedor).toMatchObject({
      name: a.acolhedor.name,
      email: a.acolhedor.email,
      phone: null,
      role: 'acolhedor',
      status: 'active',
      last_seen_at: seen.toISOString(),
    });
    expect(Date.parse(acolhedor?.created_at ?? '')).not.toBeNaN();
    expect(users.find((u) => u.id === invited.id)).toMatchObject({ status: 'invited', last_seen_at: null });
    expect(res.body).not.toContain('scrypt$');
    expect(res.body).not.toContain('password');
  });
});

describe('POST /api/users', () => {
  it('cria o usuário convidado na organização do Gestor e envia o convite', async () => {
    const a = await seedOrg(t().admin, { name: 'Igreja da Paz' });
    const session = await createSession(t().admin, a.gestor);

    const res = await create(session, { name: '  Joana   Lima ', email: ' Joana@Paz.org ', role: 'acolhedor', phone: '(11) 91234-5678' });
    expect(res.status).toBe(201);
    const user = res.json.user;
    expect(user).toMatchObject({
      name: 'Joana Lima',
      email: 'Joana@Paz.org',
      phone: '11912345678',
      role: 'acolhedor',
      status: 'invited',
      last_seen_at: null,
    });
    expect(await userRow(user.id)).toMatchObject({ status: 'invited', email_key: 'joana@paz.org', password_hash: null });
    expect(await count('users WHERE id = $1 AND organization_id = $2', [user.id, a.org.id])).toBe(1);

    expect(mailbox.messages).toHaveLength(1);
    const mail = mailbox.messages[0]!;
    expect(mail.to).toBe('Joana@Paz.org');
    expect(mail.text).toContain(a.gestor.name);
    expect(mail.text).toContain('Igreja da Paz');
    expect((await acceptInvite(lastInviteToken())).status).toBe(200);
    expect((await userRow(user.id))?.status).toBe('active');
  });

  it('e-mail já usado, com maiúsculas diferentes ou em outra organização, responde 409 e não cria nada', async () => {
    const a = await seedOrg(t().admin);
    const b = await createOrg(t().admin);
    await createUser(t().admin, { org: b, email: 'maria@outra.org' });
    const session = await createSession(t().admin, a.gestor);
    const before = await count('users', []);

    const sameOrg = await create(session, { name: 'Outra', email: a.acolhedor.email.toUpperCase(), role: 'acolhedor' });
    const otherOrg = await create(session, { name: 'Maria', email: 'MARIA@Outra.org', role: 'gestor' });
    for (const res of [sameOrg, otherOrg]) {
      expect([res.status, res.json]).toEqual([409, { error: 'Este e-mail já está em uso.', field: 'email' }]);
    }
    expect(await count('users', [])).toBe(before);
    expect(mailbox.messages).toHaveLength(0);
  });

  it('se o SES falhar, o usuário fica criado e a resposta é 502 com a mensagem do design e o usuário', async () => {
    const a = await seedOrg(t().admin);
    const session = await createSession(t().admin, a.gestor);
    mailbox.failWith(new Error('SES fora do ar'));

    const res = await create(session, { name: 'Pedro', email: 'pedro@paz.org', role: 'acolhedor' });
    expect(res.status).toBe(502);
    expect(res.json.error).toBe("Usuário criado, mas o convite não foi enviado. Use 'Reenviar convite'.");
    expect(res.json.user).toMatchObject({ email: 'pedro@paz.org', status: 'invited' });
    expect(await userRow(res.json.user.id)).toMatchObject({ status: 'invited' });
    expect(await count("auth_tokens WHERE user_id = $1 AND kind = 'invite'", [res.json.user.id])).toBe(1);
    expect(JSON.stringify(res.logs)).not.toContain('pedro@paz.org');

    // O Gestor reenvia quando o SES volta
    mailbox.failWith(null);
    expect((await resend(session, res.json.user.id)).status).toBe(204);
    expect((await acceptInvite(lastInviteToken())).status).toBe(200);
  });

  it('valida a entrada com mensagem em português', async () => {
    const a = await seedOrg(t().admin);
    const session = await createSession(t().admin, a.gestor);
    const res = await create(session, { name: 'Sem e-mail', email: 'nao-e-email', role: 'acolhedor' });
    expect([res.status, res.json]).toEqual([422, { error: 'E-mail inválido', field: 'email' }]);
    const role = await create(session, { name: 'X', email: 'x@paz.org', role: 'admin' });
    expect([role.status, role.json]).toEqual([422, { error: 'Perfil inválido', field: 'role' }]);
  });
});

describe('PATCH /api/users/:id', () => {
  it('edita nome, telefone e perfil', async () => {
    const a = await seedOrg(t().admin);
    const session = await createSession(t().admin, a.gestor);

    const res = await patch(session, a.acolhedor.id, { name: 'Novo Nome', phone: '(21) 3333-4444', role: 'gestor' });
    expect(res.status).toBe(200);
    expect(res.json.user).toMatchObject({ id: a.acolhedor.id, name: 'Novo Nome', phone: '2133334444', role: 'gestor', status: 'active' });
    expect(await userRow(a.acolhedor.id)).toMatchObject({ name: 'Novo Nome', role: 'gestor' });

    const cleared = await patch(session, a.acolhedor.id, { phone: null });
    expect(cleared.json.user).toMatchObject({ name: 'Novo Nome', phone: null, role: 'gestor' });
    expect((await patch(session, a.acolhedor.id, {})).status).toBe(422);
  });

  it('desativar encerra as sessões e mantém visitantes, notas e eventos; reativar exige novo login', async () => {
    const a = await seedOrg(t().admin);
    const session = await createSession(t().admin, a.gestor);
    const acolhedorSession = await createSession(t().admin, a.acolhedor);
    await addNoteAndEvent(a.org.id, a.visitor.id, a.acolhedor);
    expect((await me(acolhedorSession)).status).toBe(200);

    const res = await patch(session, a.acolhedor.id, { status: 'deactivated' });
    expect([res.status, res.json.user.status]).toEqual([200, 'deactivated']);
    const denied = await me(acolhedorSession);
    expect([denied.status, denied.json]).toEqual([401, SESSION_EXPIRED]);
    expect(await count('sessions WHERE user_id = $1 AND revoked_at IS NULL', [a.acolhedor.id])).toBe(0);
    expect(await count('visitors WHERE responsible_id = $1', [a.acolhedor.id])).toBe(1);
    expect(await count('notes WHERE author_id = $1', [a.acolhedor.id])).toBe(1);
    expect(await count('visitor_events WHERE actor_id = $1', [a.acolhedor.id])).toBe(1);

    const back = await patch(session, a.acolhedor.id, { status: 'active' });
    expect([back.status, back.json.user.status]).toEqual([200, 'active']);
    expect((await me(acolhedorSession)).status).toBe(401);
    const login = await call('POST', '/api/auth/login', { body: { email: a.acolhedor.email, password: TEST_PASSWORD } });
    expect(login.status).toBe(200);
  });

  it('convidado desativado perde o convite pendente e, liberado de novo, volta a convidado', async () => {
    const a = await seedOrg(t().admin);
    const session = await createSession(t().admin, a.gestor);
    const created = await create(session, { name: 'Lia', email: 'lia@paz.org', role: 'acolhedor' });
    const oldToken = lastInviteToken();

    expect((await patch(session, created.json.user.id, { status: 'deactivated' })).json.user.status).toBe('deactivated');
    const back = await patch(session, created.json.user.id, { status: 'active' });
    expect(back.json.user.status).toBe('invited');
    expect((await acceptInvite(oldToken)).json).toEqual(INVITE_GONE);
  });
});

describe('Regra do último Gestor ativo', () => {
  it('o único Gestor ativo não pode ser rebaixado, desativado nem removido', async () => {
    const a = await seedOrg(t().admin);
    // Convidado e desativado não contam como Gestor ativo
    await createUser(t().admin, { org: a.org, role: 'gestor', status: 'invited' });
    await createUser(t().admin, { org: a.org, role: 'gestor', status: 'deactivated' });
    const session = await createSession(t().admin, a.gestor);

    for (const res of [
      await patch(session, a.gestor.id, { role: 'acolhedor' }),
      await patch(session, a.gestor.id, { status: 'deactivated' }),
      await remove(session, a.gestor.id),
    ]) {
      expect([res.status, res.json]).toEqual([409, GESTOR_REQUIRED]);
    }
    expect(await userRow(a.gestor.id)).toMatchObject({ role: 'gestor', status: 'active' });
    expect((await me(session)).status).toBe(200);
  });

  it('com outro Gestor ativo, o primeiro pode ser rebaixado; aí o segundo fica protegido', async () => {
    const a = await seedOrg(t().admin);
    const other = await createUser(t().admin, { org: a.org, role: 'gestor' });
    const session = await createSession(t().admin, a.gestor);

    expect((await patch(session, other.id, { role: 'acolhedor' })).status).toBe(200);
    expect((await patch(session, a.gestor.id, { role: 'acolhedor' })).json).toEqual(GESTOR_REQUIRED);
  });

  it('conflito otimista: a nova tentativa relê os Gestores ativos e recusa tirar o último', async () => {
    // Simula o DSQL: "A rebaixa B" e "B rebaixa A" ao mesmo tempo. A transação de A lê {A, B} com
    // FOR UPDATE; antes do COMMIT dela, a de B grava; o COMMIT de A falha com 40001 e o withTx repete.
    const a = await seedOrg(t().admin);
    const b = await createUser(t().admin, { org: a.org, role: 'gestor' });
    const session = await createSession(t().admin, a.gestor);
    const queries: string[] = [];
    let raced = false;
    const racing = spyDb(t().db, queries, async (text, run) => {
      if (text !== 'COMMIT' || raced) return;
      raced = true;
      await run('ROLLBACK');
      await run("UPDATE users SET role = 'acolhedor' WHERE id = $1", [a.gestor.id]);
      throw Object.assign(new Error('change conflicts with another transaction (OC000)'), { code: '40001', severity: 'ERROR' });
    });

    const res = await withDb(racing, () => patch(session, b.id, { role: 'acolhedor' }));
    expect([res.status, res.json]).toEqual([409, GESTOR_REQUIRED]);
    expect(queries.filter((q) => q.includes('FOR UPDATE'))).toHaveLength(2);
    expect(await userRow(b.id)).toMatchObject({ role: 'gestor', status: 'active' });
  });
});

async function addNoteAndEvent(orgId: string, visitorId: string, author: { id: string; name: string }) {
  await t().admin.query(
    "INSERT INTO notes (organization_id, visitor_id, author_id, author_name, body) VALUES ($1, $2, $3, $4, 'Liguei e conversamos')",
    [orgId, visitorId, author.id, author.name],
  );
  await t().admin.query(
    "INSERT INTO visitor_events (organization_id, visitor_id, type, actor_id, actor_name) VALUES ($1, $2, 'created', $3, $4)",
    [orgId, visitorId, author.id, author.name],
  );
}

describe('DELETE /api/users/:id', () => {
  it('limpa o Responsável, mantém author_name e actor_name e apaga sessões, tokens e o usuário', async () => {
    const a = await seedOrg(t().admin);
    const session = await createSession(t().admin, a.gestor);
    const acolhedorSession = await createSession(t().admin, a.acolhedor);
    await withTx(t().db, (tx) => issueAuthToken(tx, { userId: a.acolhedor.id, kind: 'reset', now: Date.now() }));
    await addNoteAndEvent(a.org.id, a.visitor.id, a.acolhedor);

    const res = await remove(session, a.acolhedor.id);
    expect(res.status).toBe(204);
    expect(await userRow(a.acolhedor.id)).toBeUndefined();
    const visitor = await t().admin.query('SELECT responsible_id, created_by FROM visitors WHERE id = $1', [a.visitor.id]);
    expect(visitor.rows).toEqual([{ responsible_id: null, created_by: a.acolhedor.id }]);
    const note = await t().admin.query('SELECT author_id, author_name FROM notes WHERE visitor_id = $1', [a.visitor.id]);
    expect(note.rows).toEqual([{ author_id: a.acolhedor.id, author_name: a.acolhedor.name }]);
    const event = await t().admin.query('SELECT actor_id, actor_name FROM visitor_events WHERE visitor_id = $1', [a.visitor.id]);
    expect(event.rows).toEqual([{ actor_id: a.acolhedor.id, actor_name: a.acolhedor.name }]);
    expect(await count('sessions WHERE user_id = $1', [a.acolhedor.id])).toBe(0);
    expect(await count('auth_tokens WHERE user_id = $1', [a.acolhedor.id])).toBe(0);

    expect((await me(acolhedorSession)).status).toBe(401);
    expect((await list(session)).json.users.map((u) => u.id)).toEqual([a.gestor.id]);
    expect([(await remove(session, a.acolhedor.id)).status]).toEqual([404]);
  });

  it('limpa o Responsável em lotes de até 2.900 visitantes, cada um na sua transação', async () => {
    const a = await seedOrg(t().admin);
    const session = await createSession(t().admin, a.gestor);
    await t().admin.query(
      `INSERT INTO visitors (organization_id, workflow_id, stage_id, responsible_id, created_by, full_name, first_visit_date)
       SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, $4::uuid, 'Lote ' || g, CURRENT_DATE FROM generate_series(1, 2950) AS g`,
      [a.org.id, a.workflow.id, a.workflow.stages[0]!.id, a.acolhedor.id],
    );
    const queries: string[] = [];

    const res = await withDb(spyDb(t().db, queries), () => remove(session, a.acolhedor.id));
    expect(res.status).toBe(204);
    expect(queries.filter((q) => q.startsWith('UPDATE visitors SET responsible_id = NULL'))).toHaveLength(2);
    expect(await count('visitors WHERE organization_id = $1 AND responsible_id IS NULL', [a.org.id])).toBe(2951);
  }, 30_000);

  it('o lote dos visitantes também para no limite de bytes, sem ficar vazio', () => {
    const rows = [{ bytes: 5 }, { bytes: 4 }, { bytes: 2 }];
    expect(takeWithinBytes(rows, 9)).toEqual([{ bytes: 5 }, { bytes: 4 }]);
    expect(takeWithinBytes(rows, 3)).toEqual([{ bytes: 5 }]);
    expect(takeWithinBytes([], 3)).toEqual([]);
  });
});

describe('POST /api/users/:id/invite', () => {
  it('gera um convite novo, invalida o anterior e só vale para quem ainda não aceitou', async () => {
    const a = await seedOrg(t().admin);
    const session = await createSession(t().admin, a.gestor);
    const created = await create(session, { name: 'Rui', email: 'rui@paz.org', role: 'acolhedor' });
    const first = lastInviteToken();

    expect((await resend(session, created.json.user.id)).status).toBe(204);
    const second = lastInviteToken();
    expect(second).not.toBe(first);
    expect(mailbox.messages.at(-1)?.text).toContain(a.gestor.name);
    expect((await acceptInvite(first)).json).toEqual(INVITE_GONE);
    expect((await acceptInvite(second)).status).toBe(200);

    const again = await resend(session, created.json.user.id);
    expect([again.status, again.json]).toEqual([409, { error: 'O convite só pode ser reenviado para usuários com convite pendente.' }]);
  });

  it('falha do SES no reenvio responde 502', async () => {
    const a = await seedOrg(t().admin);
    const invited = await createUser(t().admin, { org: a.org, status: 'invited' });
    const session = await createSession(t().admin, a.gestor);
    mailbox.failWith(new Error('SES fora do ar'));
    const res = await resend(session, invited.id);
    expect([res.status, res.json]).toEqual([502, { error: 'O convite não foi enviado. Tente de novo em alguns minutos.' }]);
  });
});

describe('GET /api/users/assignable', () => {
  it('devolve só os usuários ativos da organização, com id e nome', async () => {
    const a = await seedOrg(t().admin);
    await createUser(t().admin, { org: a.org, status: 'invited' });
    await createUser(t().admin, { org: a.org, status: 'deactivated' });
    await seedOrg(t().admin);
    const session = await createSession(t().admin, a.gestor);

    const res = await call<{ users: { id: string; name: string }[] }>('GET', '/api/users/assignable', { session });
    expect(res.status).toBe(200);
    expect(res.json.users).toEqual(
      [a.acolhedor, a.gestor].map((u) => ({ id: u.id, name: u.name })).sort((x, y) => x.name.localeCompare(y.name, 'pt-BR')),
    );
  });
});

describe('Permissões e isolamento', () => {
  it('Acolhedor recebe 403 em todas as rotas e nada muda', async () => {
    const a = await seedOrg(t().admin);
    const session = await createSession(t().admin, a.acolhedor);
    const before = await count('users', []);
    const id = a.gestor.id;

    for (const res of [
      await list(session),
      await call('GET', '/api/users/assignable', { session }),
      await create(session, { name: 'X', email: 'x@paz.org', role: 'gestor' }),
      await patch(session, id, { role: 'acolhedor' }),
      await patch(session, a.acolhedor.id, { role: 'gestor' }),
      await remove(session, id),
      await resend(session, id),
    ]) {
      expect([res.status, res.json]).toEqual([403, FORBIDDEN]);
    }
    expect(await count('users', [])).toBe(before);
    expect(await userRow(a.acolhedor.id)).toMatchObject({ role: 'acolhedor' });
    expect(mailbox.messages).toHaveLength(0);
  });

  it('usuário de outra organização, inexistente ou com id malformado responde 404', async () => {
    const a = await seedOrg(t().admin);
    const b = await seedOrg(t().admin);
    const invitedB = await createUser(t().admin, { org: b.org, status: 'invited' });
    const session = await createSession(t().admin, a.gestor);

    for (const id of [b.acolhedor.id, '00000000-0000-4000-8000-000000000000', 'nao-e-uuid']) {
      for (const res of [await patch(session, id, { name: 'Tomado' }), await remove(session, id)]) {
        expect([res.status, res.json]).toEqual([404, NOT_FOUND]);
      }
    }
    expect((await resend(session, invitedB.id)).json).toEqual(NOT_FOUND);
    expect(await userRow(b.acolhedor.id)).toMatchObject({ name: b.acolhedor.name, status: 'active' });
    expect(mailbox.messages).toHaveLength(0);
  });
});

describe('nextStatus', () => {
  it('liberar desativado volta a active só com senha; convidado continua convidado', () => {
    expect(nextStatus({ status: 'deactivated', hasPassword: true }, 'active')).toBe('active');
    expect(nextStatus({ status: 'deactivated', hasPassword: false }, 'active')).toBe('invited');
    expect(nextStatus({ status: 'invited', hasPassword: false }, 'active')).toBe('invited');
    expect(nextStatus({ status: 'invited', hasPassword: false }, 'deactivated')).toBe('deactivated');
    expect(nextStatus({ status: 'active', hasPassword: true }, undefined)).toBe('active');
  });
});
