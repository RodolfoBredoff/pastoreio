// Leitura da sessão contra o DDL real (PGlite com as migrations no dialeto postgres).
import { PGlite } from '@electric-sql/pglite';
import { SESSION_IDLE_TIMEOUT_MS } from '@visitantes/shared/auth/tokens';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db, Row } from '../db/client';
import { migrate } from '../db/migrate';
import {
  authenticate,
  generateSessionToken,
  hashSessionToken,
  LAST_SEEN_REFRESH_MS,
  SESSION_COOKIE,
  sessionCookie,
} from './session';

const PEPPER = 'pepper-de-teste';
const NOW = Date.parse('2026-12-22T15:00:00Z');
const MIN = 60_000;

let pglite: PGlite;
let connects = 0;
let failUpdate: Error | null = null;

const db: Db = {
  connect: async () => {
    connects++;
    return {
      query: async <R extends Row = Row>(text: string, params?: unknown[]) => {
        if (failUpdate && text.trimStart().startsWith('UPDATE')) throw failUpdate;
        const r = await pglite.query<R>(text, params);
        return { rows: r.rows, rowCount: r.affectedRows ?? null };
      },
      release: () => {},
    };
  },
};

beforeAll(async () => {
  pglite = new PGlite();
  await migrate(pglite, { dialect: 'postgres' });
});
afterAll(async () => {
  await pglite.close();
});
beforeEach(async () => {
  connects = 0;
  failUpdate = null;
  await pglite.exec('TRUNCATE sessions, users, organizations CASCADE');
});

type Seed = { status?: string; role?: string; lastSeenAt?: number; revokedAt?: number | null };

async function seed(opts: Seed = {}) {
  const org = await pglite.query<{ id: string }>(`INSERT INTO organizations (name) VALUES ('Igreja') RETURNING id`);
  const orgId = org.rows[0]!.id;
  const user = await pglite.query<{ id: string }>(
    `INSERT INTO users (organization_id, name, email, email_key, role, status)
     VALUES ($1, 'Ana', 'ana@exemplo.com', 'ana@exemplo.com', $2, $3) RETURNING id`,
    [orgId, opts.role ?? 'acolhedor', opts.status ?? 'active'],
  );
  const userId = user.rows[0]!.id;
  const token = generateSessionToken();
  const session = await pglite.query<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, last_seen_at, revoked_at) VALUES ($1, $2, $3, $4) RETURNING id`,
    [
      userId,
      hashSessionToken(token, PEPPER),
      new Date(opts.lastSeenAt ?? NOW - MIN),
      opts.revokedAt == null ? null : new Date(opts.revokedAt),
    ],
  );
  return { orgId, userId, token, sessionId: session.rows[0]!.id };
}

const auth = (cookies: string[], extra: { pepper?: string; onRefreshError?: (e: unknown) => void } = {}) =>
  authenticate({ cookies, pepper: extra.pepper ?? PEPPER, db: () => db, now: NOW, ...(extra.onRefreshError ? { onRefreshError: extra.onRefreshError } : {}) });

async function lastSeen(sessionId: string): Promise<number> {
  const r = await pglite.query<{ last_seen_at: Date }>('SELECT last_seen_at FROM sessions WHERE id = $1', [sessionId]);
  return r.rows[0]!.last_seen_at.getTime();
}

describe('formato do token e do cookie', () => {
  it('token de 32 bytes em base64url, hash SHA-256 em hexadecimal e cookie __Host- restrito', () => {
    const token = generateSessionToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateSessionToken()).not.toBe(token);
    expect(hashSessionToken('a', 'b')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSessionToken('a', 'b')).not.toBe(hashSessionToken('a', 'c'));
    expect(sessionCookie(token)).toBe(`__Host-vs=${token}; Path=/; Max-Age=604800; HttpOnly; Secure; SameSite=Strict`);
  });
});

describe('authenticate', () => {
  it('sem cookie ou com token malformado não consulta o banco', async () => {
    expect(await auth([])).toBeNull();
    expect(await auth(['outro=1'])).toBeNull();
    expect(await auth([`${SESSION_COOKIE}=curto`])).toBeNull();
    expect(await auth([`${SESSION_COOKIE}=${'a'.repeat(42)}!`])).toBeNull();
    expect(connects).toBe(0);
  });

  it('sessão válida devolve o ator; com atividade recente não regrava last_seen_at', async () => {
    const s = await seed({ role: 'gestor', lastSeenAt: NOW - MIN });
    const result = await auth([`${SESSION_COOKIE}=${s.token}`]);
    expect(result).toEqual({
      session: { sessionId: s.sessionId, actor: { userId: s.userId, orgId: s.orgId, role: 'gestor' }, userName: 'Ana' },
    });
    expect(await lastSeen(s.sessionId)).toBe(NOW - MIN);
  });

  it('depois de 10 min sem atualizar, grava last_seen_at e renova o cookie', async () => {
    const s = await seed({ lastSeenAt: NOW - LAST_SEEN_REFRESH_MS - 1 });
    const result = await auth([`${SESSION_COOKIE}=${s.token}`]);
    expect(result?.setCookie).toBe(sessionCookie(s.token));
    expect(await lastSeen(s.sessionId)).toBe(NOW);
  });

  it('vale com exatamente 7 dias sem atividade e expira 1 ms depois', async () => {
    const ok = await seed({ lastSeenAt: NOW - SESSION_IDLE_TIMEOUT_MS });
    expect(await auth([`${SESSION_COOKIE}=${ok.token}`])).not.toBeNull();
    await pglite.exec('TRUNCATE sessions, users, organizations CASCADE');
    const expired = await seed({ lastSeenAt: NOW - SESSION_IDLE_TIMEOUT_MS - 1 });
    expect(await auth([`${SESSION_COOKIE}=${expired.token}`])).toBeNull();
  });

  it('recusa sessão revogada, token desconhecido e pepper diferente', async () => {
    const revoked = await seed({ revokedAt: NOW - MIN });
    expect(await auth([`${SESSION_COOKIE}=${revoked.token}`])).toBeNull();
    expect(await auth([`${SESSION_COOKIE}=${generateSessionToken()}`])).toBeNull();
    await pglite.exec('TRUNCATE sessions, users, organizations CASCADE');
    const s = await seed();
    expect(await auth([`${SESSION_COOKIE}=${s.token}`], { pepper: 'outro-pepper' })).toBeNull();
  });

  it('usuário desativado ou só convidado recebe null mesmo com sessão aberta (Req. 3.10)', async () => {
    for (const status of ['deactivated', 'invited']) {
      await pglite.exec('TRUNCATE sessions, users, organizations CASCADE');
      const s = await seed({ status });
      expect(await auth([`${SESSION_COOKIE}=${s.token}`]), status).toBeNull();
    }
  });

  it('falha ao gravar last_seen_at não derruba a requisição', async () => {
    const s = await seed({ lastSeenAt: NOW - LAST_SEEN_REFRESH_MS - MIN });
    failUpdate = Object.assign(new Error('change conflicts with another transaction (OC000)'), { code: '40001', severity: 'ERROR' });
    const errors: unknown[] = [];
    const result = await auth([`${SESSION_COOKIE}=${s.token}`], { onRefreshError: (e) => errors.push(e) });
    expect(result?.session.actor.userId).toBe(s.userId);
    expect(result?.setCookie).toBeUndefined();
    expect(errors).toEqual([failUpdate]);
  });
});
