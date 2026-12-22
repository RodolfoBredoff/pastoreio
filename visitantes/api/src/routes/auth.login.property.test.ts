// Property 5 (Req. 3.2): todo login que falha recebe a mesma resposta, seja qual for o motivo.
//
// Cada execução grava uma organização com usuários ativos, desativados e convidados e faz de 1 a 6
// tentativas que devem falhar:
// - senha errada de um usuário ativo (qualquer texto ou uma senha parecida com a certa); "errada"
//   quer dizer outro `canonicalPassword`, como na Property 8;
// - e-mail desconhecido: texto qualquer (inclusive com caracteres de controle), endereço qualquer,
//   ou o e-mail de um usuário com uma diferença que o `emailKey` não junta (caractere a mais ou a
//   menos, espaço no meio, caractere invisível, letra cirílica ou de largura total no lugar da latina);
// - usuário desativado, com a senha certa ou errada;
// - usuário convidado, que ainda não tem senha.
// Os usuários existentes são chamados com o e-mail em outra grafia que o `emailKey` junta
// (maiúsculas trocadas, espaços nas bordas, NFD), para a busca achar o usuário e a falha vir da senha
// ou da situação dele. Toda falha deve devolver exatamente o mesmo resultado da Lambda que um e-mail
// desconhecido fixo (status, cabeçalhos, corpo, nenhum Set-Cookie), contar uma falha em
// `login_throttle` e calcular exatamente um scrypt com o custo de produção, para que nem a resposta
// nem o trabalho feito revelem se o e-mail existe ou se a senha está certa. No fim de cada execução,
// o controle positivo: a senha certa de um usuário ativo, com o e-mail em outra grafia, entra.
//
// U+0000 e outros caracteres de controle ficam nos geradores das tentativas: no e-mail desconhecido,
// no caractere inserido no e-mail de um usuário, na senha qualquer e no fim da senha certa (`mais-um`
// e `nul-no-fim`). Foi com eles que a propriedade achou dois erros: e-mail com NUL dava 500 (o
// Postgres não aceita NUL num parâmetro de texto) e a senha certa com NULs a mais no fim entrava (o
// HMAC do scrypt completa a senha com zeros). Os dois contraexemplos estão em `REGRESSIONS`, que o
// fast-check roda antes dos casos sorteados. As senhas gravadas não têm NUL, porque `hashPassword`
// recusa. A falha é conferida na linha de `login_throttle` pela chave do contrato de
// repos/login-throttle.ts (`rowKey`: NUL vira U+FFFD).
//
// O `x-request-id` da resposta repete o id da requisição do API Gateway; as tentativas usam o mesmo id
// fixo, para que os cabeçalhos possam ser comparados por inteiro.
//
// Custo do scrypt: o vi.mock de node:crypto embrulha `scrypt`. Ele registra os parâmetros pedidos
// (N, r, p e tamanho da chave) e calcula com N de no máximo 2^10 em vez de 2^15. A rota e
// auth/password.ts rodam sem mudança, e os hashes dos usuários são gravados com o custo de produção
// (`scrypt$15$8$1$...`, por `setPasswordHasher`), então a rota pede o mesmo scrypt que pediria em
// produção; hash e verificação usam o mesmo N reduzido e continuam conferindo entre si. Cada scrypt
// custa uns 2 ms em vez de 70 ms. O teste não mede tempo de relógio: a garantia de tempo é haver um
// único cálculo, com os mesmos parâmetros, em todo caminho.
//
// O bloqueio por tentativas (Property 6) fica de fora da propriedade: o banco é apagado no começo de
// cada execução e nenhuma linha de bloqueio passa de 4 falhas nela, então nenhuma tentativa chega ao
// 429. Um teste de regressão à parte confere que um e-mail com NUL chega ao 429 junto com um e-mail
// desconhecido, com as mesmas respostas.
import type { UserStatus } from '@visitantes/shared/users';
import { emailKey } from '@visitantes/shared/email';
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { canonicalPassword, hashPassword } from '../auth/password.ts';
import { createHandler } from '../handler.ts';
import type { HttpResult } from '../http.ts';
import { buildEvent, useApi } from '../test/call.ts';
import { createOrg, createUser, setPasswordHasher } from '../test/factories.ts';

/** Parâmetros de cada scrypt pedido desde o último `attempt`, na ordem. */
const kdf = vi.hoisted(() => ({
  calls: [] as { N: number | undefined; r: number | undefined; p: number | undefined; keylen: number }[],
}));

vi.mock(import('node:crypto'), async (importOriginal) => {
  const actual = await importOriginal();
  /** N efetivo máximo (1 MiB com r=8). */
  const CHEAP_N = 2 ** 10;
  const scrypt = (...[password, salt, keylen, options, callback]: Parameters<typeof actual.scrypt>): void => {
    kdf.calls.push({ N: options.N, r: options.r, p: options.p, keylen });
    actual.scrypt(password, salt, keylen, { ...options, N: Math.min(options.N ?? CHEAP_N, CHEAP_N) }, callback);
  };
  return { ...actual, scrypt: scrypt as typeof actual.scrypt };
});

const t = useApi();

beforeAll(() => {
  // Hash com o custo de produção (o padrão das fábricas é N=2^10), calculado barato pelo mock.
  setPasswordHasher((password) => hashPassword(password));
});
afterAll(() => {
  setPasswordHasher(null);
});

/** Custo de produção do design (N=2^15, r=8, p=1, chave de 32 bytes). */
const PRODUCTION_SCRYPT = { N: 2 ** 15, r: 8, p: 1, keylen: 32 };
const GENERIC_BODY = JSON.stringify({ error: 'E-mail ou senha inválidos' });
const T0 = Date.parse('2026-12-22T15:00:00Z');
const REQUEST_ID = 'property-5-login';

let clock = T0;
const handler = createHandler({ now: () => clock, logSink: () => {} });

/** `POST /api/auth/login` pelo handler da Lambda, no instante `now`, com o id de requisição fixo. */
async function attempt(email: string, password: string, now: number): Promise<HttpResult> {
  clock = now;
  const event = buildEvent('POST', '/api/auth/login', { body: { email, password } });
  kdf.calls.length = 0;
  return handler({ ...event, requestContext: { ...event.requestContext, requestId: REQUEST_ID } });
}

/**
 * Chave da linha de `login_throttle` do e-mail, pelo contrato de repos/login-throttle.ts: o `emailKey`
 * com U+0000 trocado por U+FFFD, cortado em 254 caracteres.
 */
function rowKey(email: string): string {
  return Array.from(emailKey(email).replaceAll('\u0000', '\ufffd')).slice(0, 254).join('');
}

async function failuresOf(key: string): Promise<unknown> {
  const { rows } = await t().admin.query<{ failures: unknown }>('SELECT failures FROM login_throttle WHERE email_key = $1', [
    key,
  ]);
  return rows[0]?.failures ?? null;
}

// ---------------------------------------------------------------------------
// Geradores
// ---------------------------------------------------------------------------

/** Caracteres de controle C0 e C1, que no `unit: 'binary'` puro quase nunca aparecem. */
const CONTROL_CHARS = ['\u0000', '\u0001', '\u0007', '\u001b', '\u001f', '\u007f', '\u0085', '\u009f'];
const anyCharArb = fc.oneof(fc.constantFrom(...CONTROL_CHARS), fc.string({ minLength: 1, maxLength: 1, unit: 'binary' }));

/** Espaços que `trim()` tira, e com ele o `loginSchema` e o `emailKey`. */
const TRIMMED = [' ', '\t', '\n', '\r', '\u00a0', '\u2003', '\u3000', '\ufeff'];
const edgeArb = fc.array(fc.constantFrom(...TRIMMED), { maxLength: 3 }).map((chars) => chars.join(''));

/** Outra grafia do mesmo e-mail para o `emailKey`: espaços nas bordas, maiúsculas trocadas e NFD. */
type Fold = { lead: string; trail: string; flips: boolean[]; nfd: boolean };
const foldArb: fc.Arbitrary<Fold> = fc.record({
  lead: edgeArb,
  trail: edgeArb,
  flips: fc.array(fc.boolean(), { maxLength: 32 }),
  nfd: fc.boolean(),
});

function swapCase(c: string): string {
  const lower = c.toLowerCase();
  return c === lower ? c.toUpperCase() : lower;
}

function applyFold(email: string, fold: Fold): string {
  const body = Array.from(email)
    .map((c, i) => (fold.flips[i] === true ? swapCase(c) : c))
    .join('');
  return fold.lead + (fold.nfd ? body.normalize('NFD') : body) + fold.trail;
}

/** Diferença que o `emailKey` não junta, aplicada ao e-mail de um usuário. */
type Miss =
  | { op: 'inserir'; at: number; char: string }
  | { op: 'apagar'; at: number }
  | { op: 'espaco-dentro'; at: number }
  | { op: 'parecido'; at: number; style: 'cirilico' | 'largura-total' };

/**
 * Inclui caracteres invisíveis que `trim()` não tira: espaço de largura zero, word joiner, hífen
 * opcional e o NUL.
 */
const INSERTED = ['a', 'Z', '0', '.', '-', '_', '+', '\u200b', '\u2060', '\u00ad', '\u0000'];
const CYRILLIC: Readonly<Record<string, string>> = { a: 'а', c: 'с', e: 'е', o: 'о', p: 'р', x: 'х', y: 'у', i: 'і' };

const missArb: fc.Arbitrary<Miss> = fc.oneof(
  fc.record({ op: fc.constant('inserir' as const), at: fc.nat(), char: fc.constantFrom(...INSERTED) }),
  fc.record({ op: fc.constant('apagar' as const), at: fc.nat() }),
  fc.record({ op: fc.constant('espaco-dentro' as const), at: fc.nat() }),
  fc.record({
    op: fc.constant('parecido' as const),
    at: fc.nat(),
    style: fc.constantFrom('cirilico' as const, 'largura-total' as const),
  }),
);

/** Letra parecida (cirílica, ou ASCII em largura total), ou `null` se não há uma para `c`. */
function lookalike(c: string, style: 'cirilico' | 'largura-total'): string | null {
  if (style === 'cirilico') return CYRILLIC[c.toLowerCase()] ?? null;
  return /^[A-Za-z0-9]$/.test(c) ? String.fromCodePoint(c.codePointAt(0)! + 0xfee0) : null;
}

function applyMiss(email: string, miss: Miss): string {
  const chars = Array.from(email);
  const n = chars.length;
  const insertAt = (pos: number, s: string) => [...chars.slice(0, pos), s, ...chars.slice(pos)].join('');
  switch (miss.op) {
    case 'inserir':
      return insertAt(miss.at % (n + 1), miss.char);
    case 'apagar':
      return chars.filter((_, i) => i !== miss.at % n).join('');
    case 'espaco-dentro':
      return insertAt(1 + (miss.at % (n - 1)), ' ');
    case 'parecido': {
      for (let k = 0; k < n; k++) {
        const i = (miss.at + k) % n;
        const swapped = lookalike(chars[i]!, miss.style);
        if (swapped !== null) return chars.map((c, j) => (j === i ? swapped : c)).join('');
      }
      return insertAt(miss.at % (n + 1), '\u200b');
    }
  }
}

/**
 * Senha errada: qualquer texto, ou uma senha parecida com a certa. `nul-no-fim` acrescenta `nuls`
 * vezes U+0000, que o HMAC do scrypt confundiria com o preenchimento da senha certa.
 */
type Wrong =
  | { kind: 'qualquer'; value: string }
  | {
      kind: 'parecida';
      op: 'mais-um' | 'menos-um' | 'maiusculas' | 'espaco-no-fim' | 'nul-no-fim';
      extra: string;
      nuls: number;
    };

const anyPasswordArb = fc.string({ minLength: 1, maxLength: 40, unit: 'binary' });

const wrongArb: fc.Arbitrary<Wrong> = fc.oneof(
  anyPasswordArb.map((value) => ({ kind: 'qualquer' as const, value })),
  fc.record({
    kind: fc.constant('parecida' as const),
    op: fc.constantFrom(
      'mais-um' as const,
      'menos-um' as const,
      'maiusculas' as const,
      'espaco-no-fim' as const,
      'nul-no-fim' as const,
    ),
    extra: fc.oneof(fc.constantFrom(...CONTROL_CHARS), fc.string({ minLength: 1, maxLength: 1, unit: 'grapheme-composite' })),
    nuls: fc.integer({ min: 1, max: 3 }),
  }),
);

function applyWrong(right: string, wrong: Wrong): string {
  if (wrong.kind === 'qualquer') return wrong.value;
  switch (wrong.op) {
    case 'mais-um':
      return right + wrong.extra;
    case 'menos-um':
      return Array.from(right).slice(0, -1).join('');
    case 'maiusculas':
      return right.toUpperCase();
    case 'espaco-no-fim':
      return `${right} `;
    case 'nul-no-fim':
      return right + '\u0000'.repeat(wrong.nuls);
  }
}

type UserSpec = { email: string; password: string; status: UserStatus };

/** E-mail de usuário com maiúsculas e letras acentuadas (já em NFC). */
const userEmailArb = fc.stringMatching(/^[A-Za-z0-9ÉÇéçãü][A-Za-z0-9._+éçãü-]{0,14}@[a-z0-9]{1,10}\.(org|com\.br|local)$/);

/**
 * Caractere de senha gravada: qualquer um, inclusive de controle, menos U+0000, que `hashPassword`
 * recusa (auth/password.ts).
 */
const storedCharArb = anyCharArb.filter((c) => c !== '\u0000');

/** De 3 a 5 usuários com `emailKey` diferentes; os três primeiros são ativo, desativado e convidado. */
const FIXED_STATUSES: readonly UserStatus[] = ['active', 'deactivated', 'invited'];
const usersArb: fc.Arbitrary<UserSpec[]> = fc
  .uniqueArray(
    fc.record({
      email: userEmailArb,
      password: fc.string({ minLength: 8, maxLength: 24, unit: storedCharArb }),
      status: fc.constantFrom<UserStatus>('active', 'deactivated', 'invited'),
    }),
    { minLength: 3, maxLength: 5, selector: (u) => emailKey(u.email) },
  )
  .map((users) => users.map((u, i) => ({ ...u, status: FIXED_STATUSES[i] ?? u.status })));

/** Texto que o `loginSchema` aceita como e-mail (1 a 254 caracteres depois do trim). */
const unknownEmailArb = fc
  .oneof(
    fc.string({ minLength: 1, maxLength: 60, unit: anyCharArb }),
    fc.string({ minLength: 1, maxLength: 40, unit: 'grapheme' }),
    fc.emailAddress(),
  )
  .filter((s) => s.trim().length > 0 && s.trim().length <= 254);

/** `pick` escolhe o usuário (módulo a quantidade com a situação pedida). */
type AttemptSpec =
  | { kind: 'senha-errada'; pick: number; fold: Fold; wrong: Wrong }
  | { kind: 'email-desconhecido'; email: string; password: string }
  | { kind: 'email-quase-igual'; pick: number; miss: Miss; fold: Fold; password: string | null }
  | { kind: 'desativado'; pick: number; fold: Fold; rightPassword: boolean; wrong: Wrong }
  | { kind: 'convidado'; pick: number; fold: Fold; password: string };

const attemptArb: fc.Arbitrary<AttemptSpec> = fc.oneof(
  fc.record({ kind: fc.constant('senha-errada' as const), pick: fc.nat(), fold: foldArb, wrong: wrongArb }),
  fc.record({ kind: fc.constant('email-desconhecido' as const), email: unknownEmailArb, password: anyPasswordArb }),
  fc.record({
    kind: fc.constant('email-quase-igual' as const),
    pick: fc.nat(),
    miss: missArb,
    fold: foldArb,
    // null: a senha do usuário de quem o e-mail foi copiado
    password: fc.option(anyPasswordArb),
  }),
  fc.record({
    kind: fc.constant('desativado' as const),
    pick: fc.nat(),
    fold: foldArb,
    rightPassword: fc.boolean(),
    wrong: wrongArb,
  }),
  fc.record({ kind: fc.constant('convidado' as const), pick: fc.nat(), fold: foldArb, password: anyPasswordArb }),
);

type Scenario = { users: UserSpec[]; attempts: AttemptSpec[]; control: { pick: number; fold: Fold } };

const scenarioArb: fc.Arbitrary<Scenario> = fc.record({
  users: usersArb,
  attempts: fc.array(attemptArb, { minLength: 1, maxLength: 6 }),
  control: fc.record({ pick: fc.nat(), fold: foldArb }),
});

// ---------------------------------------------------------------------------
// Contraexemplos já encontrados (rodam antes dos casos sorteados)
// ---------------------------------------------------------------------------

const NO_FOLD: Fold = { lead: '', trail: '', flips: [], nfd: false };
const NUL_AT_END = (nuls: number): Wrong => ({ kind: 'parecida', op: 'nul-no-fim', extra: 'a', nuls });

const REGRESSION_USERS: UserSpec[] = [
  { email: 'ana@igreja.org', password: 'senha-secreta', status: 'active' },
  { email: 'bia@igreja.org', password: 'senha-secreta', status: 'deactivated' },
  { email: 'caio@igreja.org', password: 'senha-secreta', status: 'invited' },
  // Senha só de caracteres de controle, como a "\0" × 8 do contraexemplo, mas sem NUL
  { email: 'davi@igreja.org', password: '\u0001'.repeat(8), status: 'active' },
];

/**
 * - seed 503364392: e-mail desconhecido "\u0000" (ou "a\u0000b@x.org") dava 500, porque o Postgres
 *   recusa NUL nas consultas de `login_throttle` e `users` (22021).
 * - seed -576469599: o usuário ativo com a senha "\u0000" × 8 entrava com "\u0000" × 7. Senha gravada
 *   com NUL agora é impossível (`hashPassword` recusa); o que sobra do mesmo erro é a senha certa com
 *   NULs a mais no fim, que dá a mesma chave no scrypt.
 * As seeds não reproduzem mais os mesmos valores, porque os geradores mudaram (senha gravada sem NUL e
 * a operação `nul-no-fim`), por isso os casos estão escritos aqui.
 */
const REGRESSIONS: [Scenario][] = [
  [
    {
      users: REGRESSION_USERS,
      attempts: [
        { kind: 'email-desconhecido', email: '\u0000', password: 'senha-qualquer' },
        { kind: 'email-desconhecido', email: 'a\u0000b@x.org', password: 'senha-secreta' },
        // O e-mail de um usuário com um NUL no meio, e a senha certa dele
        { kind: 'email-quase-igual', pick: 0, miss: { op: 'inserir', at: 3, char: '\u0000' }, fold: NO_FOLD, password: null },
      ],
      control: { pick: 0, fold: NO_FOLD },
    },
  ],
  [
    {
      users: REGRESSION_USERS,
      attempts: [
        { kind: 'senha-errada', pick: 0, fold: NO_FOLD, wrong: NUL_AT_END(1) }, // "senha-secreta\0"
        { kind: 'senha-errada', pick: 1, fold: NO_FOLD, wrong: NUL_AT_END(3) }, // "\u0001" × 8 + "\0" × 3
        { kind: 'senha-errada', pick: 1, fold: NO_FOLD, wrong: { kind: 'qualquer', value: '\u0000'.repeat(7) } },
        { kind: 'desativado', pick: 0, fold: NO_FOLD, rightPassword: false, wrong: NUL_AT_END(1) },
      ],
      control: { pick: 1, fold: NO_FOLD },
    },
  ],
];

type Resolved = { kind: AttemptSpec['kind']; email: string; password: string };

function withStatus(users: readonly UserSpec[], status: UserStatus, pick: number): UserSpec {
  const group = users.filter((u) => u.status === status);
  return group[pick % group.length]!;
}

/** E-mail e senha da tentativa. Descarta (fc.pre) a execução se a falha gerada seria um acerto. */
function resolve(spec: AttemptSpec, users: readonly UserSpec[], keys: ReadonlySet<string>): Resolved {
  const wrongFor = (right: string, wrong: Wrong): string => {
    const password = applyWrong(right, wrong);
    fc.pre(canonicalPassword(password) !== canonicalPassword(right));
    return password;
  };
  switch (spec.kind) {
    case 'senha-errada': {
      const user = withStatus(users, 'active', spec.pick);
      return { kind: spec.kind, email: applyFold(user.email, spec.fold), password: wrongFor(user.password, spec.wrong) };
    }
    case 'email-desconhecido':
      fc.pre(!keys.has(emailKey(spec.email)));
      return { kind: spec.kind, email: spec.email, password: spec.password };
    case 'email-quase-igual': {
      const user = users[spec.pick % users.length]!;
      const email = applyFold(applyMiss(user.email, spec.miss), spec.fold);
      fc.pre(!keys.has(emailKey(email)));
      return { kind: spec.kind, email, password: spec.password ?? user.password };
    }
    case 'desativado': {
      const user = withStatus(users, 'deactivated', spec.pick);
      const password = spec.rightPassword ? user.password : wrongFor(user.password, spec.wrong);
      return { kind: spec.kind, email: applyFold(user.email, spec.fold), password };
    }
    case 'convidado': {
      const user = withStatus(users, 'invited', spec.pick);
      return { kind: spec.kind, email: applyFold(user.email, spec.fold), password: spec.password };
    }
  }
}

// ---------------------------------------------------------------------------
// Propriedade
// ---------------------------------------------------------------------------

describe('Property 5: Mensagem genérica de login', () => {
  // Feature: visitantes-app, Property 5: Mensagem genérica de login
  // **Validates: Requirements 3.2**
  it('senha errada, e-mail desconhecido, desativado e convidado recebem a mesma resposta, com um scrypt de produção cada', async () => {
    const { admin } = t();

    // Referência: um e-mail que nunca é cadastrado.
    const reference = await attempt('ninguem@exemplo.invalid', 'senha-qualquer-1', T0);
    expect(reference.statusCode).toBe(401);
    expect(reference.body).toBe(GENERIC_BODY);
    expect(reference.cookies ?? []).toEqual([]);
    expect(Object.keys(reference.headers).map((h) => h.toLowerCase())).not.toContain('set-cookie');
    expect(kdf.calls).toEqual([PRODUCTION_SCRYPT]);

    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ users, attempts, control }) => {
        const keys = new Set(users.map((u) => emailKey(u.email)));
        const resolved = attempts.map((spec) => resolve(spec, users, keys));
        // Até 4 falhas por linha de bloqueio: nenhuma tentativa, nem o controle positivo, chega ao 429.
        const perKey = new Map<string, number>();
        for (const { email } of resolved) perKey.set(rowKey(email), (perKey.get(rowKey(email)) ?? 0) + 1);
        fc.pre([...perKey.values()].every((n) => n <= 4));

        await t().reset();
        const org = await createOrg(admin);
        const rows = new Map<string, string>();
        for (const u of users) {
          const password = u.status === 'invited' ? null : u.password;
          const row = await createUser(admin, { org, email: u.email, status: u.status, password });
          rows.set(u.email, row.id);
        }

        const expectedFailures = new Map<string, number[]>();
        let now = T0;
        for (const a of resolved) {
          now += 1000;
          const where = `${a.kind}: ${JSON.stringify(a.email)} / ${JSON.stringify(a.password)}`;
          const res = await attempt(a.email, a.password, now);
          expect(res, where).toStrictEqual(reference);
          expect(kdf.calls, where).toEqual([PRODUCTION_SCRYPT]);
          const key = rowKey(a.email);
          const failures = [...(expectedFailures.get(key) ?? []), now];
          expectedFailures.set(key, failures);
          expect(await failuresOf(key), where).toEqual(failures);
        }

        // Controle positivo: a senha certa de um usuário ativo, com o e-mail em outra grafia.
        const active = withStatus(users, 'active', control.pick);
        const email = applyFold(active.email, control.fold);
        expect(emailKey(email)).toBe(emailKey(active.email));
        const ok = await attempt(email, active.password, now + 1000);
        const where = `controle: ${JSON.stringify(email)}`;
        expect(ok.statusCode, where).toBe(200);
        expect((JSON.parse(ok.body) as { user: { id: string } }).user.id, where).toBe(rows.get(active.email));
        expect(ok.cookies ?? [], where).toHaveLength(1);
        expect(ok.cookies?.[0], where).toMatch(/^__Host-vs=[A-Za-z0-9_-]{43};/);
        expect(kdf.calls, where).toEqual([PRODUCTION_SCRYPT]);
      }),
      // Os contraexemplos contam no numRuns: ficam 150 casos sorteados
      { numRuns: 150 + REGRESSIONS.length, examples: REGRESSIONS },
    );
  }, 180_000);

  it('regressão: um e-mail com NUL conta falhas e chega ao 429 junto com um e-mail desconhecido, com as mesmas respostas', async () => {
    const sixAttempts = async (email: string) => {
      await t().reset();
      const results: HttpResult[] = [];
      for (let i = 0; i < 6; i++) {
        results.push(await attempt(email, 'senha-qualquer-1', T0 + i * 1000));
        // Bloqueado (a 6ª), a senha não é conferida
        expect(kdf.calls, `${JSON.stringify(email)} #${i + 1}`).toEqual(i < 5 ? [PRODUCTION_SCRYPT] : []);
      }
      return { results, failures: await failuresOf(rowKey(email)) };
    };

    const unknown = await sixAttempts('ninguem@exemplo.invalid');
    expect(unknown.results.map((r) => r.statusCode)).toEqual([401, 401, 401, 401, 401, 429]);
    expect(unknown.failures).toEqual([0, 1, 2, 3, 4].map((i) => T0 + i * 1000));
    for (const email of ['\u0000', 'a\u0000b@x.org', 'ana@igreja.org\u0000'])
      expect(await sixAttempts(email), JSON.stringify(email)).toStrictEqual(unknown);
  });
});
