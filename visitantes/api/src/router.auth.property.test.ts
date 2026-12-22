// Property 28 (Req. 16.1): toda rota fora da lista pública do design exige sessão válida.
//
// O handler é o de handler.ts (`createHandler`) com as dependências reais: `PUBLIC_ROUTES` de
// router.ts, guarda de origem com os segredos de teste e `authenticate` de auth/session.ts contra o
// PGlite de test/db.ts. Só os handlers das rotas viram espiões, o relógio fica fixo e o log é descartado.
//
// A lista pública esperada está escrita aqui a partir do design ("Pipeline de cada requisição" e a
// coluna "Perfil" da tabela "Endpoints"), sem importar `PUBLIC_ROUTES`: uma rota acrescentada por
// engano a `PUBLIC_ROUTES` continua sendo testada como privada, e a propriedade falha.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allowedOriginFromEnv } from './auth/origin-guard.ts';
import { SESSION_COOKIE, type AuthSession } from './auth/session.ts';
import { createHandler } from './handler.ts';
import { isStateChangingMethod, json, type HttpEvent } from './http.ts';
import { isPublicRoute, PUBLIC_ROUTES, ROUTES, type Route, type RouteContext } from './router.ts';
import type { SqlClient } from './db/client.ts';
import { buildEvent, useApi } from './test/call.ts';
import { createOrg, createSession, createUser, type OrgRow } from './test/factories.ts';

/** Rotas públicas do design. Todas as outras exigem sessão. */
const DESIGN_PUBLIC_ROUTES: readonly string[] = [
  'POST /api/auth/login',
  'POST /api/auth/forgot',
  'POST /api/auth/reset',
  'POST /api/auth/accept-invite',
  'GET /api/health',
];

const routeKey = (r: { method: string; path: string }): string => `${r.method} ${r.path}`;
const PRIVATE_ROUTES: readonly Route[] = ROUTES.filter((r) => !DESIGN_PUBLIC_ROUTES.includes(routeKey(r)));

// Prazos escritos a partir do design ("Sessão": inválida se now - last_seen_at > 7 dias), sem usar
// as constantes do código.
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const IDLE_LIMIT_MS = 7 * DAY;
/** Relógio do handler, fixo para que os prazos das sessões gravadas sejam exatos. */
const NOW = Date.parse('2026-12-22T15:00:00Z');

type Role = 'gestor' | 'acolhedor';

/** Credencial da requisição. Só `valido` deve chegar ao handler da rota. */
type Credential =
  | { kind: 'sem-cookie' }
  | { kind: 'malformado'; value: string }
  | { kind: 'desconhecido'; token: string }
  | { kind: 'adulterado'; role: Role; change: 'padding' | 'truncado' | 'troca'; at: number }
  | { kind: 'revogado'; role: Role; idleMs: number; revokedAgoMs: number }
  | { kind: 'expirado'; role: Role; overMs: number }
  | { kind: 'inativo'; role: Role; status: 'deactivated' | 'invited'; idleMs: number }
  | { kind: 'valido'; role: Role; idleMs: number };

const roleArb = fc.constantFrom<Role>('gestor', 'acolhedor');

/** Tempo sem uso dentro do prazo: inclui 0, os dois lados do corte de 10 min e exatamente 7 dias. */
const idleArb = fc.oneof(
  fc.constantFrom(0, 10 * MIN, 10 * MIN + 1, IDLE_LIMIT_MS),
  fc.integer({ min: 0, max: IDLE_LIMIT_MS }),
);

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Valor do cookie que não tem o formato do token (32 bytes em base64url, 43 caracteres). */
const malformedArb = fc.oneof(
  fc.constant(''),
  fc.stringMatching(/^[A-Za-z0-9_-]{1,42}$/),
  fc.stringMatching(/^[A-Za-z0-9_-]{44,80}$/),
  fc
    .tuple(
      fc.stringMatching(/^[A-Za-z0-9_-]{42}$/),
      fc.constantFrom('+', '/', '=', '.', '!', '%', '"', '~', 'ç'),
      fc.nat({ max: 42 }),
    )
    .map(([s, bad, at]) => s.slice(0, at) + bad + s.slice(at)),
);

/** Token bem formado que não está no banco. */
const unknownTokenArb = fc
  .uint8Array({ minLength: 32, maxLength: 32 })
  .map((bytes) => Buffer.from(bytes).toString('base64url'));

const credentialArb: fc.Arbitrary<Credential> = fc.oneof(
  fc.constant({ kind: 'sem-cookie' as const }),
  malformedArb.map((value) => ({ kind: 'malformado' as const, value })),
  unknownTokenArb.map((token) => ({ kind: 'desconhecido' as const, token })),
  fc.record({
    kind: fc.constant('adulterado' as const),
    role: roleArb,
    change: fc.constantFrom('padding' as const, 'truncado' as const, 'troca' as const),
    at: fc.nat({ max: 42 }),
  }),
  fc.record({
    kind: fc.constant('revogado' as const),
    role: roleArb,
    idleMs: idleArb,
    revokedAgoMs: fc.integer({ min: 0, max: 30 * DAY }),
  }),
  fc.record({
    kind: fc.constant('expirado' as const),
    role: roleArb,
    overMs: fc.oneof(fc.constant(1), fc.integer({ min: 1, max: 365 * DAY })),
  }),
  fc.record({
    kind: fc.constant('inativo' as const),
    role: roleArb,
    status: fc.constantFrom('deactivated' as const, 'invited' as const),
    idleMs: idleArb,
  }),
  fc.record({ kind: fc.constant('valido' as const), role: roleArb, idleMs: idleArb }),
);

type HeaderCase = 'lower' | 'title' | 'upper';

/** Forma da requisição, aplicada a todas as rotas privadas na mesma execução. */
type Shape = {
  /** Valores de `:id` e `:stageId`, codificados no caminho. */
  params: [string, string];
  query: [string, string][];
  body: { text: string | undefined; wellFormed: boolean };
  contentType: string;
  headerCase: HeaderCase;
  /** Em GET, manda também o `Origin` do portal (opcional nos métodos que não alteram dados). */
  originOnSafe: boolean;
  /** Payload 2.0 (`event.cookies`) ou cabeçalho `cookie`. */
  cookieIn: 'event' | 'header';
  otherCookies: string[];
  sessionCookieFirst: boolean;
};

const segmentArb = fc.oneof(fc.uuid(), fc.string({ minLength: 1, maxLength: 24, unit: 'grapheme' }));

const shapeArb: fc.Arbitrary<Shape> = fc.record({
  params: fc.tuple(segmentArb, segmentArb),
  query: fc.array(fc.tuple(fc.string({ maxLength: 8 }), fc.string({ maxLength: 16 })), { maxLength: 3 }),
  body: fc.oneof(
    fc.constant({ text: undefined, wellFormed: true }),
    fc.jsonValue({ maxDepth: 2 }).map((v) => ({ text: JSON.stringify(v), wellFormed: true })),
    fc.constantFrom('{nome:', '[1,', "{'a':1}", 'undefined').map((text) => ({ text, wellFormed: false })),
  ),
  contentType: fc.constantFrom('application/json', 'application/json; charset=utf-8', 'Application/JSON'),
  headerCase: fc.constantFrom<HeaderCase>('lower', 'title', 'upper'),
  originOnSafe: fc.boolean(),
  cookieIn: fc.constantFrom('event' as const, 'header' as const),
  otherCookies: fc.subarray(['tema=escuro', 'vs=abc', '_ga=GA1.2.3.4', '__Host-outro=1']),
  sessionCookieFirst: fc.boolean(),
});

function caseName(name: string, style: HeaderCase): string {
  if (style === 'lower') return name;
  if (style === 'upper') return name.toUpperCase();
  return name
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('-');
}

/** Evento como o CloudFront entregaria (segredo e Origin válidos), com a forma e o cookie pedidos. */
function requestFor(route: Route, shape: Shape, sessionValue: string | undefined): HttpEvent {
  let i = 0;
  const path = route.path.replace(/:[A-Za-z]+/g, () => encodeURIComponent(shape.params[i++] ?? 'x'));
  const qs = new URLSearchParams(shape.query).toString();
  const hasBody = shape.body.text !== undefined;
  const base = buildEvent(route.method, qs === '' ? path : `${path}?${qs}`, {
    ...(hasBody ? { body: shape.body.text } : {}),
    headers: {
      ...(hasBody ? { 'content-type': shape.contentType } : {}),
      ...(!isStateChangingMethod(route.method) && shape.originOnSafe ? { origin: allowedOriginFromEnv() } : {}),
    },
  });

  const session = sessionValue === undefined ? [] : [`${SESSION_COOKIE}=${sessionValue}`];
  const cookies = shape.sessionCookieFirst ? [...session, ...shape.otherCookies] : [...shape.otherCookies, ...session];

  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(base.headers ?? {})) {
    if (value !== undefined) headers[caseName(name, shape.headerCase)] = value;
  }
  if (shape.cookieIn === 'header' && cookies.length > 0) headers[caseName('cookie', shape.headerCase)] = cookies.join('; ');

  return { ...base, headers, ...(shape.cookieIn === 'event' && cookies.length > 0 ? { cookies } : {}) };
}

function mangle(token: string, change: 'padding' | 'truncado' | 'troca', at: number): string {
  if (change === 'padding') return `${token}=`;
  if (change === 'truncado') return token.slice(0, -1);
  const c = token.charAt(at);
  const swapped = B64URL.charAt((B64URL.indexOf(c) + 1) % B64URL.length);
  return token.slice(0, at) + swapped + token.slice(at + 1);
}

/**
 * Grava no banco o que a credencial precisa (usuário e sessão) e devolve o valor do cookie
 * `__Host-vs` e a sessão que o handler deve receber (`null` quando a requisição deve dar 401).
 */
async function prepare(
  admin: SqlClient,
  org: OrgRow,
  cred: Credential,
): Promise<{ cookie: string | undefined; expected: AuthSession | null }> {
  switch (cred.kind) {
    case 'sem-cookie':
      return { cookie: undefined, expected: null };
    case 'malformado':
      return { cookie: cred.value, expected: null };
    case 'desconhecido':
      return { cookie: cred.token, expected: null };
    case 'adulterado': {
      const user = await createUser(admin, { org, role: cred.role });
      const s = await createSession(admin, user, { lastSeenAt: new Date(NOW) });
      return { cookie: mangle(s.token, cred.change, cred.at), expected: null };
    }
    case 'revogado': {
      const user = await createUser(admin, { org, role: cred.role });
      const s = await createSession(admin, user, {
        lastSeenAt: new Date(NOW - cred.idleMs),
        revokedAt: new Date(NOW - cred.revokedAgoMs),
      });
      return { cookie: s.token, expected: null };
    }
    case 'expirado': {
      const user = await createUser(admin, { org, role: cred.role });
      const s = await createSession(admin, user, { lastSeenAt: new Date(NOW - IDLE_LIMIT_MS - cred.overMs) });
      return { cookie: s.token, expected: null };
    }
    case 'inativo': {
      const user = await createUser(admin, { org, role: cred.role, status: cred.status });
      const s = await createSession(admin, user, { lastSeenAt: new Date(NOW - cred.idleMs) });
      return { cookie: s.token, expected: null };
    }
    case 'valido': {
      const user = await createUser(admin, { org, role: cred.role });
      const s = await createSession(admin, user, { lastSeenAt: new Date(NOW - cred.idleMs) });
      return {
        cookie: s.token,
        expected: { sessionId: s.id, actor: { userId: user.id, orgId: org.id, role: cred.role }, userName: user.name },
      };
    }
  }
}

const t = useApi();

describe('rotas públicas', () => {
  it('PUBLIC_ROUTES e isPublicRoute dão exatamente as rotas públicas do design, todas registradas', () => {
    expect(PUBLIC_ROUTES.map(routeKey).sort()).toEqual([...DESIGN_PUBLIC_ROUTES].sort());
    expect(ROUTES.filter((r) => isPublicRoute(r)).map(routeKey).sort()).toEqual([...DESIGN_PUBLIC_ROUTES].sort());
    expect(PRIVATE_ROUTES).toHaveLength(ROUTES.length - DESIGN_PUBLIC_ROUTES.length);
  });
});

describe('Property 28: Autenticação obrigatória', () => {
  // Feature: visitantes-app, Property 28: Autenticação obrigatória
  // **Validates: Requirements 16.1**
  it('toda rota privada sem sessão válida responde 401 sem rodar o handler; com sessão válida, o handler roda', async () => {
    const { admin } = t();
    const org = await createOrg(admin);
    const calls: RouteContext[] = [];
    const handler = createHandler({
      routes: ROUTES.map((r) => ({
        method: r.method,
        path: r.path,
        handler: async (ctx: RouteContext) => {
          calls.push(ctx);
          return json(200, { ok: true });
        },
      })),
      now: () => NOW,
      logSink: () => {},
    });

    await fc.assert(
      fc.asyncProperty(credentialArb, shapeArb, async (cred, shape) => {
        const { cookie, expected } = await prepare(admin, org, cred);
        for (const route of PRIVATE_ROUTES) {
          calls.length = 0;
          const res = await handler(requestFor(route, shape, cookie));
          const where = `${cred.kind}: ${routeKey(route)}`;
          if (expected === null) {
            expect(res.statusCode, where).toBe(401);
            expect(calls, where).toHaveLength(0);
            expect(res.cookies ?? [], where).toEqual([]);
          } else if (isStateChangingMethod(route.method) && !shape.body.wellFormed) {
            // A sessão passou; o JSON malformado para no passo seguinte do pipeline (400), antes do handler.
            expect(res.statusCode, where).toBe(400);
            expect(calls, where).toHaveLength(0);
          } else {
            expect(res.statusCode, where).toBe(200);
            expect(calls, where).toHaveLength(1);
            expect(calls[0]?.route, where).toBe(route.path);
            expect(calls[0]?.method, where).toBe(route.method);
            expect(calls[0]?.auth, where).toEqual(expected);
          }
        }
      }),
      // Cada execução manda a mesma credencial e a mesma forma de requisição a todas as rotas privadas.
      { numRuns: 200 },
    );
  }, 120_000);
});
