import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Authentication } from './auth/session';
import { setDb, type Db } from './db/client';
import { httpError } from './errors';
import { createHandler, handler, type AuthenticateFn } from './handler';
import { json, type HttpEvent } from './http';
import type { LogEntry } from './log';
import { PUBLIC_ROUTES, ROUTES, type Route, type RouteContext } from './router';
import { setSecrets } from './secrets';

const SECRET = 'segredo-da-origem';
const ORIGIN = 'https://visitantes.skillia.click';
const SECRETS = { originVerify: SECRET, sessionPepper: 'pepper' };

type EventOptions = {
  headers?: Record<string, string>;
  body?: string;
  cookies?: string[];
  query?: string;
  requestId?: string;
};

/** Evento como o CloudFront entrega: com o segredo e, nos métodos que alteram, com o Origin do portal. */
function event(method: string, path: string, opts: EventOptions = {}): HttpEvent {
  const changes = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  return {
    version: '2.0',
    rawPath: path,
    rawQueryString: opts.query ?? '',
    headers: { 'x-origin-verify': SECRET, ...(changes ? { origin: ORIGIN } : {}), ...opts.headers },
    ...(opts.cookies ? { cookies: opts.cookies } : {}),
    requestContext: { http: { method }, ...(opts.requestId ? { requestId: opts.requestId } : {}) },
    ...(opts.body !== undefined ? { body: opts.body, isBase64Encoded: false } : {}),
  };
}

const parse = (body: string) => JSON.parse(body) as Record<string, unknown>;

/** Banco que falha o teste se for usado. */
const forbiddenDb: Db = {
  connect: async () => {
    throw new Error('o banco não deveria ser usado aqui');
  },
};

describe('handler da Lambda (dependências padrão)', () => {
  let connects = 0;
  const countingDb: Db = {
    connect: async () => {
      connects++;
      return forbiddenDb.connect();
    },
  };
  beforeAll(() => {
    setSecrets(SECRETS);
    setDb(countingDb);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterAll(() => {
    setSecrets(null);
    setDb(undefined);
    vi.restoreAllMocks();
  });
  afterEach(() => {
    connects = 0;
  });

  it('GET /api/health responde 200 {ok:true} sem tocar no banco', async () => {
    const res = await handler(event('GET', '/api/health', { requestId: 'abc-123' }));
    expect(res.statusCode).toBe(200);
    expect(parse(res.body)).toEqual({ ok: true });
    expect(res.headers['x-request-id']).toBe('abc-123');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(connects).toBe(0);
  });

  it('sem X-Origin-Verify responde 403 "Acesso negado" antes de tudo', async () => {
    const res = await handler(event('GET', '/api/health', { headers: { 'x-origin-verify': 'errado' } }));
    expect(res.statusCode).toBe(403);
    expect(parse(res.body)).toEqual({ error: 'Acesso negado' });
    const post = event('POST', '/api/auth/login', { headers: { origin: 'https://evil.example' }, body: '{}' });
    expect((await handler(post)).statusCode).toBe(403);
    expect(connects).toBe(0);
  });

  it('rota autenticada sem cookie responde 401 sem tocar no banco', async () => {
    const res = await handler(event('GET', '/api/me'));
    expect(res.statusCode).toBe(401);
    expect(parse(res.body)).toEqual({ error: 'Sua sessão expirou. Entre novamente.' });
    expect(connects).toBe(0);
  });

  it('toda rota fora da lista pública responde 401 sem sessão', async () => {
    for (const route of ROUTES) {
      if (PUBLIC_ROUTES.some((p) => p.method === route.method && p.path === route.path)) continue;
      const path = route.path.replace(/:[a-zA-Z]+/g, '00000000-0000-4000-8000-000000000000');
      const res = await handler(event(route.method, path));
      expect(res.statusCode, `${route.method} ${route.path}`).toBe(401);
    }
    expect(connects).toBe(0);
  });
});

describe('pipeline (createHandler)', () => {
  const ACTOR = { userId: 'u1', orgId: 'o1', role: 'gestor' as const };
  const SESSION: Authentication = { session: { sessionId: 's1', actor: ACTOR, userName: 'Ana' } };

  function setup(opts: { routes?: Route[]; auth?: Authentication | null; secrets?: () => Promise<typeof SECRETS> } = {}) {
    const logs: LogEntry[] = [];
    const calls: RouteContext[] = [];
    const authCalls: Parameters<AuthenticateFn>[0][] = [];
    const record =
      (status = 200) =>
      async (ctx: RouteContext) => {
        calls.push(ctx);
        return json(status, { ok: true });
      };
    const routes: Route[] = opts.routes ?? [
      { method: 'GET', path: '/api/health', handler: record() },
      { method: 'POST', path: '/api/auth/login', handler: record() },
      { method: 'GET', path: '/api/items', handler: record() },
      { method: 'POST', path: '/api/items', handler: record(201) },
      { method: 'DELETE', path: '/api/items/:id', handler: record() },
    ];
    let t = 1_000;
    const h = createHandler({
      routes,
      getSecrets: opts.secrets ?? (async () => SECRETS),
      allowedOrigin: () => ORIGIN,
      authenticate: async (input) => {
        authCalls.push(input);
        return opts.auth === undefined ? SESSION : opts.auth;
      },
      logSink: (e) => logs.push(e),
      now: () => (t += 5),
    });
    return { h, logs, calls, authCalls };
  }

  it('guarda de origem vem antes do Content-Type, da rota e da sessão', async () => {
    const s = setup();
    const res = await s.h(event('POST', '/api/nada', { headers: { 'x-origin-verify': '', 'content-type': 'text/plain' }, body: 'x' }));
    expect(res.statusCode).toBe(403);
    expect(s.authCalls).toHaveLength(0);
    expect(s.calls).toHaveLength(0);
  });

  it('método que altera dados com corpo e sem application/json responde 415, antes da rota e da sessão', async () => {
    const s = setup();
    for (const [method, ct] of [
      ['POST', 'text/plain'],
      ['POST', undefined],
      ['DELETE', 'application/x-www-form-urlencoded'],
      ['POST', 'multipart/form-data; boundary=x'],
    ] as const) {
      const res = await s.h(event(method, method === 'POST' ? '/api/items' : '/api/items/1', {
        headers: ct ? { 'content-type': ct } : {},
        body: '{"a":1}',
      }));
      expect(res.statusCode, `${method} ${ct}`).toBe(415);
      expect(parse(res.body)).toEqual({ error: 'Envie os dados em JSON (Content-Type: application/json).' });
    }
    expect((await s.h(event('POST', '/api/desconhecida', { body: 'x' }))).statusCode).toBe(415);
    expect(s.authCalls).toHaveLength(0);
    expect(s.calls).toHaveLength(0);
  });

  it('sem corpo, ou em GET, o Content-Type não é exigido', async () => {
    const s = setup();
    expect((await s.h(event('DELETE', '/api/items/1'))).statusCode).toBe(200);
    expect((await s.h(event('GET', '/api/items', { body: 'ignorado' }))).statusCode).toBe(200);
    expect(s.calls.map((c) => c.body)).toEqual([undefined, undefined]);
  });

  it('404 para rota desconhecida e 405 com Allow para método errado', async () => {
    const s = setup();
    const notFound = await s.h(event('GET', '/api/nada'));
    expect(notFound.statusCode).toBe(404);
    expect(parse(notFound.body)).toEqual({ error: 'Não encontrado' });
    const wrong = await s.h(event('PUT', '/api/items'));
    expect(wrong.statusCode).toBe(405);
    expect(wrong.headers['allow']).toBe('GET, POST');
    expect(s.authCalls).toHaveLength(0);
  });

  it('rota privada sem sessão responde 401 e não roda o handler; rota pública não procura sessão', async () => {
    const s = setup({ auth: null });
    const res = await s.h(event('POST', '/api/items', { headers: { 'content-type': 'application/json' }, body: '{}' }));
    expect(res.statusCode).toBe(401);
    expect(s.calls).toHaveLength(0);
    expect((await s.h(event('GET', '/api/health'))).statusCode).toBe(200);
    expect(s.authCalls).toHaveLength(1);
  });

  it('entrega ao handler sessão, parâmetros, query e corpo; sem o segredo e sem cookie nos cabeçalhos', async () => {
    const s = setup();
    const res = await s.h(event('POST', '/api/items', {
      headers: { 'content-type': 'application/json; charset=utf-8', 'X-Custom': 'v' },
      cookies: ['__Host-vs=abc'],
      body: '{"name":"Ana"}',
      query: 'a=1&b=x%20y',
    }));
    expect(res.statusCode).toBe(201);
    const ctx = s.calls[0]!;
    expect(ctx.auth).toEqual(SESSION.session);
    expect(ctx.body).toEqual({ name: 'Ana' });
    expect(ctx.route).toBe('/api/items');
    expect(ctx.query.get('b')).toBe('x y');
    expect(ctx.headers['x-custom']).toBe('v');
    expect(ctx.headers).not.toHaveProperty('x-origin-verify');
    expect(ctx.headers).not.toHaveProperty('cookie');
    expect(s.authCalls[0]?.cookies).toEqual(['__Host-vs=abc']);
    expect(s.authCalls[0]?.secrets).toEqual(SECRETS);

    await s.h(event('DELETE', '/api/items/a%2Fb'));
    expect(s.calls[1]?.params).toEqual({ id: 'a/b' });
  });

  it('JSON malformado responde 400 depois da sessão', async () => {
    const s = setup();
    const res = await s.h(event('POST', '/api/items', { headers: { 'content-type': 'application/json' }, body: '{nome:' }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body)).toEqual({ error: 'Dados inválidos: envie um objeto JSON.' });
    expect(s.authCalls).toHaveLength(1);
    expect(s.calls).toHaveLength(0);
  });

  it('acrescenta o cookie renovado, menos quando a rota já mexe no cookie de sessão', async () => {
    const renewed = '__Host-vs=tok; Path=/; Max-Age=604800; HttpOnly; Secure; SameSite=Strict';
    const logout = '__Host-vs=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict';
    const s = setup({
      auth: { ...SESSION, setCookie: renewed },
      routes: [
        { method: 'GET', path: '/api/me', handler: async () => json(200, {}) },
        { method: 'POST', path: '/api/auth/logout', handler: async () => ({ ...json(200, {}), cookies: [logout] }) },
      ],
    });
    expect((await s.h(event('GET', '/api/me'))).cookies).toEqual([renewed]);
    expect((await s.h(event('POST', '/api/auth/logout'))).cookies).toEqual([logout]);
  });

  it('traduz os erros das rotas pela tabela e esconde os inesperados', async () => {
    const boom = Object.assign(new Error('falhou para ana@exemplo.com'), { code: 'XX000', severity: 'ERROR', detail: 'linha 11987654321' });
    const s = setup({
      routes: [
        { method: 'GET', path: '/api/forbidden', handler: async () => { throw httpError.forbidden(); } },
        { method: 'GET', path: '/api/busy', handler: async () => { throw Object.assign(new Error('OC000'), { code: '40001', severity: 'ERROR' }); } },
        { method: 'GET', path: '/api/boom', handler: async () => { throw boom; } },
      ],
    });
    expect((await s.h(event('GET', '/api/forbidden'))).statusCode).toBe(403);
    const busy = await s.h(event('GET', '/api/busy'));
    expect(busy.statusCode).toBe(503);
    expect(parse(busy.body)).toEqual({ error: 'O sistema está ocupado. Tente de novo.' });
    const res = await s.h(event('GET', '/api/boom', { requestId: 'req-9' }));
    expect(res.statusCode).toBe(500);
    expect(res.body).toBe(JSON.stringify({ error: 'Erro interno. Tente novamente.' }));
    expect(res.body).not.toContain('stack');

    const errorLine = s.logs.find((l) => l.level === 'error');
    expect(errorLine).toMatchObject({ requestId: 'req-9', msg: 'erro inesperado', route: '/api/boom', error: { code: 'XX000' } });
    const text = JSON.stringify(s.logs);
    expect(text).not.toContain('ana@exemplo.com');
    expect(text).not.toContain('11987654321');
  });

  it('falha ao ler os segredos responde 500 sem rodar a rota', async () => {
    const s = setup({ secrets: async () => { throw new Error('AccessDenied'); } });
    const res = await s.h(event('GET', '/api/health'));
    expect(res.statusCode).toBe(500);
    expect(s.calls).toHaveLength(0);
  });

  it('uma linha de log por requisição, com requestId, método, rota, status, duração e ator, sem dados da requisição', async () => {
    const s = setup();
    await s.h(event('POST', '/api/items', {
      requestId: 'req-1',
      headers: { 'content-type': 'application/json' },
      cookies: ['__Host-vs=tok-secreto'],
      body: '{"phone":"11987654321","email":"ana@exemplo.com"}',
      query: 'email=ana@exemplo.com',
    }));
    await s.h(event('GET', '/api/nada/ana@exemplo.com'));
    expect(s.logs).toHaveLength(2);
    expect(s.logs[0]).toEqual({
      requestId: 'req-1',
      method: 'POST',
      route: '/api/items',
      status: 201,
      durationMs: 5,
      userId: 'u1',
      orgId: 'o1',
      level: 'info',
      msg: 'request',
    });
    expect(s.logs[1]).toMatchObject({ method: 'GET', route: null, path: '/api/nada/[email]', status: 404 });
    expect(s.logs[1]?.['requestId']).toMatch(/^[0-9a-f-]{36}$/);
    const text = JSON.stringify(s.logs);
    for (const leaked of [SECRET, 'tok-secreto', '11987654321', 'ana@exemplo.com', 'pepper']) {
      expect(text).not.toContain(leaked);
    }
  });
});
