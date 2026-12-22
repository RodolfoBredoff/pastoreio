// Property 1 (guarda de origem, Req. 1.5) no nível do handler da Lambda.
//
// O handler é o de handler.ts (`createHandler`), com o pipeline de produção. Só as pontas são
// trocadas: as rotas de `ROUTES` com um espião no lugar do handler, `authenticate` espiã, o segredo
// sorteado em cada execução e o log descartado. O banco de `getDb()` falha e conta se for usado.
// Com isso, o único 403 possível vem da guarda: os espiões respondem 200 ou a sessão, e as outras
// etapas do pipeline respondem 400, 404, 405 ou 415.
//
// O resultado esperado vem de `guardAccepts`, escrito à parte de origin-guard.ts e http.ts, a partir
// do texto da Property 1 e do pipeline do design.
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setDb, type Db } from '../db/client';
import { ERROR_MESSAGES } from '../errors';
import { createHandler, type AuthenticateFn } from '../handler';
import { json, type HttpEvent } from '../http';
import { ROUTES, type Route, type RouteHandler } from '../router';
import { buildEvent } from '../test/call';
import { TEST_SECRETS } from '../test/constants';
import { DEFAULT_ALLOWED_ORIGIN } from './origin-guard';
import type { Authentication } from './session';

const ORIGIN = DEFAULT_ALLOWED_ORIGIN;
/** Métodos que não alteram dados (design: tudo fora destes exige também o `Origin`). */
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const SESSION: Authentication = {
  session: { sessionId: 's1', actor: { userId: 'u1', orgId: 'o1', role: 'gestor' }, userName: 'Ana' },
};
const DENIED_BODY = JSON.stringify({ error: ERROR_MESSAGES.originDenied });

// ---------------------------------------------------------------------------------------------
// Geradores
// ---------------------------------------------------------------------------------------------

const chars = (text: string) => fc.constantFrom(...text.split(''));
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const whitespaceArb = fc.string({ unit: chars(' \t\r\n\u00a0'), maxLength: 3 });

// Segredo como o de visitantes/infra/secrets.tf (`random_password`, 48 caracteres, sem especiais),
// o dos testes de integração, ou qualquer tamanho do mesmo alfabeto. Nenhum tem vírgula nem espaço.
const secretArb = fc.oneof(
  fc.constant(TEST_SECRETS.originVerify),
  fc.string({ unit: chars(ALNUM), minLength: 48, maxLength: 48 }),
  fc.string({ unit: chars(ALNUM), minLength: 1, maxLength: 64 }),
);

/** Valores parecidos com o segredo. Se um deles sair igual (troca pelo mesmo caractere), o modelo aceita. */
const secretVariantArb = (secret: string): fc.Arbitrary<string> =>
  fc.oneof(
    // um caractere trocado
    fc
      .tuple(fc.nat({ max: secret.length - 1 }), fc.string({ minLength: 1, maxLength: 1 }))
      .map(([i, c]) => secret.slice(0, i) + c + secret.slice(i + 1)),
    // prefixo e sufixo próprios (inclusive vazio)
    fc.nat({ max: secret.length - 1 }).map((n) => secret.slice(0, n)),
    fc.integer({ min: 1, max: secret.length }).map((n) => secret.slice(n)),
    // maiúsculas e minúsculas
    fc.mixedCase(fc.constant(secret)),
    fc.constantFrom(secret.toUpperCase(), secret.toLowerCase()),
    // espaços em volta
    fc
      .tuple(whitespaceArb, whitespaceArb)
      .filter(([a, b]) => a + b !== '')
      .map(([a, b]) => a + secret + b),
    // segredo com algo antes ou depois, ou repetido
    fc.string({ minLength: 1, maxLength: 8 }).map((s) => secret + s),
    fc.string({ minLength: 1, maxLength: 8 }).map((s) => s + secret),
    fc.constantFrom(`${secret}, ${secret}`, `${secret},${secret}`, ''),
    // texto qualquer
    fc.string({ maxLength: 64 }),
  );

/** Valores parecidos com a origem do portal. */
const originVariantArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(
    `${ORIGIN}/`,
    ORIGIN.replace('https://', 'http://'),
    ORIGIN.toUpperCase(),
    'https://VISITANTES.skillia.click',
    `${ORIGIN}:443`,
    `${ORIGIN}.evil.example`,
    ORIGIN.slice(0, -1),
    'https://skillia.click',
    'https://evil.example',
    'null',
    '',
    `${ORIGIN}, ${ORIGIN}`,
  ),
  fc.mixedCase(fc.constant(ORIGIN)),
  fc
    .tuple(whitespaceArb, whitespaceArb)
    .filter(([a, b]) => a + b !== '')
    .map(([a, b]) => a + ORIGIN + b),
  fc.webUrl(),
  fc.string({ maxLength: 40 }),
);

/**
 * Como um cabeçalho aparece no evento:
 * - `missing`: não aparece;
 * - `undefined`: o nome aparece com valor `undefined` (o tipo do payload permite);
 * - `single`: uma vez, com qualquer grafia do nome;
 * - `repeated`: duas vezes, com grafias diferentes do nome (o valor que chega é a junção dos dois).
 */
type HeaderSpec =
  | { kind: 'missing' }
  | { kind: 'undefined'; name: string }
  | { kind: 'single'; name: string; value: string }
  | { kind: 'repeated'; names: string[]; values: string[] };

function headerSpecArb(canonical: string, correct: string, variants: fc.Arbitrary<string>): fc.Arbitrary<HeaderSpec> {
  const nameArb = fc.mixedCase(fc.constant(canonical));
  const valueArb = fc.oneof(fc.constant(correct), variants);
  return fc.oneof(
    { weight: 1, arbitrary: fc.constant<HeaderSpec>({ kind: 'missing' }) },
    { weight: 1, arbitrary: nameArb.map((name): HeaderSpec => ({ kind: 'undefined', name })) },
    { weight: 6, arbitrary: nameArb.map((name): HeaderSpec => ({ kind: 'single', name, value: correct })) },
    {
      weight: 3,
      arbitrary: fc.record({ name: nameArb, value: variants }).map((h): HeaderSpec => ({ kind: 'single', ...h })),
    },
    {
      weight: 1,
      arbitrary: fc
        .record({
          names: fc.uniqueArray(nameArb, { minLength: 2, maxLength: 2 }),
          values: fc.array(valueArb, { minLength: 2, maxLength: 2 }),
        })
        .map((h): HeaderSpec => ({ kind: 'repeated', ...h })),
    },
  );
}

function headerEntries(spec: HeaderSpec): [string, string | undefined][] {
  switch (spec.kind) {
    case 'missing':
      return [];
    case 'undefined':
      return [[spec.name, undefined]];
    case 'single':
      return [[spec.name, spec.value]];
    case 'repeated':
      return spec.names.map((name, i) => [name, spec.values[i]]);
  }
}

// Métodos: os da API, outras grafias, outros verbos HTTP, vazio e tokens quaisquer.
const methodArb = fc.oneof(
  fc.constantFrom('GET', 'HEAD', 'OPTIONS', 'get', 'Head', 'options'),
  fc.constantFrom('POST', 'PUT', 'PATCH', 'DELETE', 'post', 'Patch', 'delete', 'PROPFIND', 'TRACE', 'CONNECT', ''),
  fc.string({ unit: chars(LETTERS), minLength: 1, maxLength: 10 }),
);

// Segmento para os parâmetros `:id` das rotas: uuid, segmento de URL ou texto sem barra.
const paramSegmentArb = fc.oneof(
  fc.uuid(),
  fc.webSegment().filter((s) => s !== ''),
  fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !s.includes('/')),
);

/** Caminho de uma rota de `ROUTES`, com os parâmetros preenchidos, e o método dela ou outro. */
const routeRequestArb = fc.constantFrom(...ROUTES).chain((route) => {
  const parts = route.path.split('/');
  const count = parts.filter((p) => p.startsWith(':')).length;
  return fc.record({
    method: fc.oneof(fc.constant(route.method), fc.constant(route.method.toLowerCase()), methodArb),
    path: fc.array(paramSegmentArb, { minLength: count, maxLength: count }).map((values) => {
      let i = 0;
      return parts.map((p) => (p.startsWith(':') ? (values[i++] ?? '') : p)).join('/');
    }),
  });
});

/** Caminho qualquer: dentro de `/api`, caminho de URL, ou texto que nem começa com barra. */
const randomRequestArb = fc.record({
  method: methodArb,
  path: fc.oneof(
    fc.array(fc.string({ maxLength: 10 }), { maxLength: 4 }).map((s) => `/api/${s.join('/')}`),
    fc.webPath(),
    fc.string({ maxLength: 30 }),
  ),
});

// Outros cabeçalhos, inclusive nomes quase iguais aos da guarda. Nunca um nome que, em minúsculas,
// seja `x-origin-verify` ou `origin`: esses só aparecem pelos `HeaderSpec`.
const GUARDED_NAMES = ['x-origin-verify', 'origin'];
const extraNameArb = fc
  .oneof(
    fc.constantFrom(
      'content-type',
      'Content-Type',
      'cookie',
      'user-agent',
      'accept',
      'referer',
      'host',
      'x-forwarded-for',
      'x-amzn-trace-id',
      'sec-fetch-site',
      'x-origin-verify-2',
      'x-origin-verif',
      'x_origin_verify',
      'xorigin-verify',
      'x-origin-verify ',
      ' x-origin-verify',
      'origin ',
      'origin2',
      'x-forwarded-origin',
    ),
    fc.string({ unit: chars(`${LETTERS}0123456789-_`), minLength: 1, maxLength: 20 }),
  )
  .filter((name) => !GUARDED_NAMES.includes(name.toLowerCase()));

const extraValueArb = (secret: string) =>
  fc.oneof(
    fc.constant(secret),
    fc.constant(ORIGIN),
    fc.constantFrom('application/json', 'application/json; charset=utf-8', 'text/plain'),
    fc.string({ maxLength: 30 }),
  );

const bodyArb = fc.option(fc.oneof(fc.json({ maxDepth: 2 }), fc.string({ maxLength: 40 })), { nil: undefined });

const cookiesArb = fc.array(
  fc.oneof(
    fc.string({ maxLength: 20 }).map((t) => `__Host-vs=${t}`),
    fc.string({ maxLength: 20 }),
  ),
  { maxLength: 3 },
);

type Case = {
  secret: string;
  method: string;
  path: string;
  verify: HeaderSpec;
  origin: HeaderSpec;
  extras: [string, string][];
  body: string | undefined;
  cookies: string[];
};

const caseArb: fc.Arbitrary<Case> = secretArb.chain((secret) =>
  fc
    .record({
      request: fc.oneof({ weight: 3, arbitrary: routeRequestArb }, { weight: 1, arbitrary: randomRequestArb }),
      verify: headerSpecArb('x-origin-verify', secret, secretVariantArb(secret)),
      origin: headerSpecArb('origin', ORIGIN, originVariantArb),
      extras: fc.array(fc.tuple(extraNameArb, extraValueArb(secret)), { maxLength: 6 }),
      body: bodyArb,
      cookies: cookiesArb,
    })
    .map(({ request, ...rest }) => ({ secret, ...request, ...rest })),
);

// ---------------------------------------------------------------------------------------------
// Modelo de referência
// ---------------------------------------------------------------------------------------------

/**
 * Property 1: a guarda aceita se e somente se `X-Origin-Verify` chega uma vez, igual ao segredo, e,
 * nos métodos que alteram dados, `Origin` chega uma vez, exatamente igual à origem do portal.
 * Um cabeçalho repetido chega como a junção dos valores com ", " (RFC 9110). Como nem o segredo nem
 * a origem têm vírgula, essa junção nunca é igual a eles: repetido é sempre recusado.
 */
function guardAccepts(c: Case): boolean {
  const secretOk = c.verify.kind === 'single' && c.verify.value === c.secret;
  if (!secretOk) return false;
  if (SAFE_METHODS.includes(c.method.toUpperCase())) return true;
  return c.origin.kind === 'single' && c.origin.value === ORIGIN;
}

function toEvent(c: Case): HttpEvent {
  const event = buildEvent(c.method, c.path, {
    ...(c.body === undefined ? {} : { body: c.body }),
    cookies: c.cookies,
  });
  // buildEvent põe o método em maiúsculas e monta os cabeçalhos padrão; aqui vale o gerado.
  event.requestContext.http.method = c.method;
  const headers: Record<string, string | undefined> = {};
  for (const [name, value] of [...c.extras, ...headerEntries(c.verify), ...headerEntries(c.origin)]) {
    headers[name] = value;
  }
  event.headers = headers;
  return event;
}

// ---------------------------------------------------------------------------------------------
// Teste
// ---------------------------------------------------------------------------------------------

describe('handler: guarda de origem', () => {
  let dbConnects = 0;
  const forbiddenDb: Db = {
    connect: async () => {
      dbConnects++;
      throw new Error('o banco não deveria ser usado aqui');
    },
  };
  beforeAll(() => {
    setDb(forbiddenDb);
  });
  afterAll(() => {
    setDb(undefined);
  });

  // Feature: visitantes-app, Property 1: Guarda de origem
  // **Validates: Requirements 1.5**
  it('responde 403 antes de rota, sessão e banco se e somente se X-Origin-Verify ou, nos métodos que alteram dados, Origin não confere', async () => {
    const seen = { accepted: 0, deniedBySecret: 0, deniedByOrigin: 0 };

    await fc.assert(
      fc.asyncProperty(caseArb, async (c) => {
        dbConnects = 0;
        const routeHandler = vi.fn<RouteHandler>(async () => json(200, { ok: true }));
        const authenticate = vi.fn<AuthenticateFn>(async () => SESSION);
        const routes: Route[] = ROUTES.map(({ method, path }) => ({ method, path, handler: routeHandler }));
        const run = createHandler({
          routes,
          getSecrets: async () => ({ ...TEST_SECRETS, originVerify: c.secret }),
          allowedOrigin: () => ORIGIN,
          authenticate,
          logSink: () => {},
        });

        const res = await run(toEvent(c));

        if (guardAccepts(c)) {
          seen.accepted++;
          // Nenhuma outra etapa responde 403 com os espiões: a guarda deixou passar.
          expect(res.statusCode).not.toBe(403);
        } else {
          if (c.verify.kind === 'single' && c.verify.value === c.secret) seen.deniedByOrigin++;
          else seen.deniedBySecret++;
          expect(res.statusCode).toBe(403);
          expect(res.body).toBe(DENIED_BODY);
          expect(routeHandler).not.toHaveBeenCalled();
          expect(authenticate).not.toHaveBeenCalled();
          expect(dbConnects).toBe(0);
        }
      }),
      { numRuns: 1000 },
    );

    // O gerador cobre os três lados da propriedade (proporções esperadas: ~30%, ~50% e ~18%).
    expect(seen.accepted).toBeGreaterThanOrEqual(100);
    expect(seen.deniedBySecret).toBeGreaterThanOrEqual(100);
    expect(seen.deniedByOrigin).toBeGreaterThanOrEqual(50);
  });
});
