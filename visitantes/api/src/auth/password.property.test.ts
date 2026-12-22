// Property 8 (hash de senha, Req. 3.7): a senha fica guardada só como hash de mão única, com sal.
//
// O formato e o custo esperados vêm do design ("Autenticação") e estão escritos aqui, sem usar as
// constantes de password.ts, para que uma constante errada faça a propriedade falhar.
//
// "q diferente de p" quer dizer outra senha depois de `canonicalPassword` (NFC, com UTF-16 inválido
// trocado por U+FFFD): "ç" composto e "c" + cedilha combinante são a mesma senha. Os geradores de q
// partem de p (um caractere trocado, inserido ou removido, prefixo, caixa, espaços em volta, outra
// normalização) ou sorteiam outra senha. Quando q cai numa grafia equivalente a p, a verificação
// deve dar verdadeiro; em todos os outros casos, falso.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalPassword, hashPassword, verifyPassword, type ScryptCost } from './password.ts';

/** Custo baixo para a maioria das execuções. A verificação usa o custo gravado no hash. */
const CHEAP: ScryptCost = { logN: 10, r: 8, p: 1 };
/** Custo dos hashes novos pelo design: N=2^15, r=8, p=1. */
const PRODUCTION: ScryptCost = { logN: 15, r: 8, p: 1 };

/** `scrypt$<log2 N>$<r>$<p>$<sal: 16 bytes em base64>$<chave: 32 bytes em base64>` */
const FORMAT = /^scrypt\$[1-9][0-9]*\$[1-9][0-9]*\$[1-9][0-9]*\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$/;

const codePointCount = (text: string) => Array.from(text).length;

// ---------------------------------------------------------------------------------------------
// Geradores
// ---------------------------------------------------------------------------------------------

const range = (min: number, max: number) => fc.integer({ min, max });
const isSurrogate = (cp: number) => cp >= 0xd800 && cp <= 0xdfff;

/** Um ponto de código por vez, para que `maxLength` do array conte caracteres como `passwordSchema`. */
const wellFormedCodePointArb: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: range(0x21, 0x7e), weight: 6 }, // ASCII visível
  { arbitrary: fc.constantFrom(0x20, 0x09, 0x0a, 0xa0, 0x2003, 0x3000), weight: 2 }, // espaços
  { arbitrary: range(0xa1, 0x24f), weight: 3 }, // Latin-1 e Latin Extended, com letras acentuadas prontas
  { arbitrary: range(0x300, 0x36f), weight: 3 }, // marcas combinantes, que o NFC junta à letra anterior
  { arbitrary: range(0x1100, 0x1175), weight: 1 }, // jamo do hangul, que o NFC junta em sílabas
  { arbitrary: fc.constantFrom(0xfb01, 0xff21, 0x2460, 0x212b), weight: 1 }, // compatibilidade e Å do ångström
  { arbitrary: range(0x1f300, 0x1faff), weight: 2 }, // emoji, fora do BMP (par substituto em UTF-16)
  { arbitrary: fc.constantFrom(0x200d, 0xfe0f, 0x1f3fb), weight: 1 }, // ZWJ, seletor de variação, tom de pele
  { arbitrary: range(0, 0x10ffff).filter((cp) => !isSurrogate(cp)), weight: 2 }, // qualquer caractere
);

/** Inclui metades soltas de pares substitutos (UTF-16 inválido), que `canonicalPassword` troca por U+FFFD. */
const codePointArb: fc.Arbitrary<number> = fc.oneof(
  { arbitrary: wellFormedCodePointArb, weight: 15 },
  { arbitrary: range(0xd800, 0xdfff), weight: 1 },
);

const fromCodePoints = (cps: readonly number[]) => String.fromCodePoint(...cps);

/** Metade das vezes com o tamanho padrão do fast-check (senhas curtas), metade com `size: 'max'` (até 200). */
const codePointsArb = (unit: fc.Arbitrary<number>) =>
  fc.oneof(
    fc.array(unit, { minLength: 8, maxLength: 200 }),
    fc.array(unit, { minLength: 8, maxLength: 200, size: 'max' }),
  );

/**
 * Senha de 8 a 200 caracteres: na maioria das vezes UTF-16 válido, às vezes com metades soltas.
 * Uma metade alta solta seguida de uma baixa vira um par e conta como um caractere só, por isso o
 * filtro final. Sem U+0000: `hashPassword` recusa senha com NUL (auth/password.ts). As edições que
 * geram q continuam podendo inserir ou trocar um caractere por NUL, e aí a verificação dá falso.
 */
const passwordArb: fc.Arbitrary<string> = fc
  .oneof(
    { arbitrary: codePointsArb(wellFormedCodePointArb), weight: 3 },
    { arbitrary: codePointsArb(codePointArb), weight: 1 },
  )
  .map(fromCodePoints)
  .filter((p) => codePointCount(p) >= 8 && codePointCount(p) <= 200 && !p.includes('\u0000'));

/** Como obter q a partir de p. Posições são tomadas módulo o tamanho de p. */
type Edit =
  | { kind: 'other'; q: string }
  | { kind: 'replace'; at: number; cp: number }
  | { kind: 'insert'; at: number; cp: number }
  | { kind: 'delete'; at: number }
  | { kind: 'prefix'; at: number }
  | { kind: 'case'; upper: boolean }
  | { kind: 'pad'; before: string; after: string }
  | { kind: 'normalize'; form: 'NFC' | 'NFD' | 'NFKC' | 'NFKD' };

const padArb = fc.constantFrom('', ' ', '\t', '\n', '\u00a0');

const editArb: fc.Arbitrary<Edit> = fc.oneof(
  fc.record({ kind: fc.constant('other' as const), q: passwordArb }),
  fc.record({ kind: fc.constant('replace' as const), at: fc.nat(), cp: codePointArb }),
  fc.record({ kind: fc.constant('insert' as const), at: fc.nat(), cp: codePointArb }),
  fc.record({ kind: fc.constant('delete' as const), at: fc.nat() }),
  fc.record({ kind: fc.constant('prefix' as const), at: fc.nat() }),
  fc.record({ kind: fc.constant('case' as const), upper: fc.boolean() }),
  fc
    .record({ kind: fc.constant('pad' as const), before: padArb, after: padArb })
    .filter(({ before, after }) => before + after !== ''),
  fc.record({ kind: fc.constant('normalize' as const), form: fc.constantFrom('NFC', 'NFD', 'NFKC', 'NFKD') }),
);

function applyEdit(p: string, edit: Edit): string {
  const cps = Array.from(p);
  const splice = (at: number, remove: number, insert: string[]) =>
    [...cps.slice(0, at), ...insert, ...cps.slice(at + remove)].join('');
  switch (edit.kind) {
    case 'other':
      return edit.q;
    case 'replace':
      return splice(edit.at % cps.length, 1, [String.fromCodePoint(edit.cp)]);
    case 'insert':
      return splice(edit.at % (cps.length + 1), 0, [String.fromCodePoint(edit.cp)]);
    case 'delete':
      return splice(edit.at % cps.length, 1, []);
    case 'prefix':
      return cps.slice(0, edit.at % cps.length).join(''); // prefixo próprio, inclusive vazio
    case 'case':
      return edit.upper ? p.toUpperCase() : p.toLowerCase();
    case 'pad':
      return edit.before + p + edit.after;
    case 'normalize':
      return p.normalize(edit.form);
  }
}

// ---------------------------------------------------------------------------------------------
// Propriedade
// ---------------------------------------------------------------------------------------------

/** Confere a Property 8 para p e q. Sem `cost`, `hashPassword` usa o custo padrão, que deve ser o do design. */
async function checkHash(p: string, q: string, cost: ScryptCost | undefined): Promise<void> {
  const expected = cost ?? PRODUCTION;
  const header = `scrypt$${expected.logN}$${expected.r}$${expected.p}$`;
  const options = cost === undefined ? {} : { cost };

  const [first, second] = await Promise.all([hashPassword(p, options), hashPassword(p, options)]);
  for (const stored of [first, second]) {
    expect(stored).toMatch(FORMAT);
    expect(stored.startsWith(header), stored).toBe(true);
    expect(stored.includes(p)).toBe(false);
    expect(stored.includes(canonicalPassword(p))).toBe(false);
    expect(await verifyPassword(p, stored)).toBe(true);
  }

  // Sal aleatório: duas chamadas dão textos diferentes, a começar pelo sal
  expect(first).not.toBe(second);
  expect(first.split('$')[4]).not.toBe(second.split('$')[4]);

  const samePassword = canonicalPassword(q) === canonicalPassword(p);
  expect(await verifyPassword(q, first)).toBe(samePassword);
}

describe('Property 8: Hash de senha', () => {
  // Feature: visitantes-app, Property 8: Hash de senha
  // **Validates: Requirements 3.7**
  it('hash(p) segue o formato versionado, não contém p, muda a cada chamada, confere com p e não com outra senha q', async () => {
    await fc.assert(
      fc.asyncProperty(passwordArb, editArb, async (p, edit) => {
        await checkHash(p, applyEdit(p, edit), CHEAP);
      }),
      { numRuns: 150 },
    );
  });

  // Feature: visitantes-app, Property 8: Hash de senha
  // **Validates: Requirements 3.7**
  it('com o custo padrão, o hash grava N=2^15, r=8 e p=1 e vale a mesma propriedade', async () => {
    await fc.assert(
      fc.asyncProperty(passwordArb, editArb, async (p, edit) => {
        await checkHash(p, applyEdit(p, edit), undefined);
      }),
      { numRuns: 4 },
    );
  }, 60_000);
});
