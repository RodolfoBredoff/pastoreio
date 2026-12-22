// Testes de exemplo do hash de senha (tarefa 8.1; Req. 3.2, 3.7, 3.8). A Property 8 fica na tarefa 8.2.
import { scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  canonicalPassword,
  DUMMY_PASSWORD_HASH,
  hashPassword,
  isSupportedCost,
  needsRehash,
  SCRYPT_COST,
  SCRYPT_MAXMEM,
  scryptMemory,
  verifyAgainstDummy,
  verifyPassword,
} from './password.ts';

const PASSWORD = 'senha-correta-123';
const CHEAP = { logN: 10, r: 8, p: 1 } as const;
/** `scrypt$15$8$1$<sal: 22 caracteres + ==>$<chave: 43 caracteres + =>` */
const PRODUCTION_FORMAT = /^scrypt\$15\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$/;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const fields = (stored: string) => {
  const [scheme, logN, r, p, salt, key] = stored.split('$') as [string, string, string, string, string, string];
  return { scheme, logN, r, p, salt, key };
};

describe('hashPassword e verifyPassword', () => {
  it('ida e volta: o hash tem o formato do design, confere com a senha e não contém a senha', async () => {
    const stored = await hashPassword(PASSWORD);
    expect(stored).toMatch(PRODUCTION_FORMAT);
    expect(stored).toHaveLength(83);
    expect(stored).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, stored)).toBe(true);
  });

  it('a chave é o scrypt da senha com N=2^15, r=8, p=1, o sal gravado e 32 bytes', async () => {
    const { salt, key } = fields(await hashPassword(PASSWORD));
    const expected = scryptSync(PASSWORD, Buffer.from(salt, 'base64'), 32, {
      N: 2 ** 15,
      r: 8,
      p: 1,
      maxmem: SCRYPT_MAXMEM,
    });
    expect(Buffer.from(key, 'base64').equals(expected)).toBe(true);
  });

  it('senha errada, com outra caixa ou com espaço a mais não confere', async () => {
    const stored = await hashPassword(PASSWORD);
    for (const wrong of ['senha-errada-123', 'SENHA-CORRETA-123', `${PASSWORD} `, ''])
      expect(await verifyPassword(wrong, stored)).toBe(false);
  });

  it('cada hash tem sal próprio: dois hashes da mesma senha diferem e ambos conferem', async () => {
    const [a, b] = await Promise.all([hashPassword(PASSWORD), hashPassword(PASSWORD)]);
    expect(fields(a).salt).not.toBe(fields(b).salt);
    expect(fields(a).key).not.toBe(fields(b).key);
    expect(await verifyPassword(PASSWORD, a)).toBe(true);
    expect(await verifyPassword(PASSWORD, b)).toBe(true);
  });

  it('a verificação usa o custo gravado no hash, não o atual', async () => {
    const cost = { logN: 11, r: 4, p: 2 };
    const stored = await hashPassword(PASSWORD, { cost });
    const { logN, r, p, salt, key } = fields(stored);
    expect([logN, r, p]).toEqual(['11', '4', '2']);
    expect(await verifyPassword(PASSWORD, stored)).toBe(true);
    expect(await verifyPassword('outra-senha-123', stored)).toBe(false);
    const expected = scryptSync(PASSWORD, Buffer.from(salt, 'base64'), 32, { N: 2 ** 11, r: 4, p: 2 });
    expect(Buffer.from(key, 'base64').equals(expected)).toBe(true);
  });

  it('normaliza em NFC: "ç" composto e decomposto são a mesma senha', async () => {
    const composed = 'coração-1234'; // U+00E7 e U+00E3
    const decomposed = 'corac\u0327a\u0303o-1234';
    expect(decomposed).not.toBe(composed);
    expect(canonicalPassword(decomposed)).toBe(composed);
    const stored = await hashPassword(decomposed, { cost: CHEAP });
    expect(await verifyPassword(composed, stored)).toBe(true);
    // NFKC ficou de fora: a ligadura "ﬁ" continua diferente de "fi"
    expect(canonicalPassword('ﬁ-senha-123')).not.toBe('fi-senha-123');
  });

  it('UTF-16 inválido vira U+FFFD, como na conversão para UTF-8', () => {
    expect(canonicalPassword('abc\uD800def')).toBe('abc\uFFFDdef');
    expect(canonicalPassword('😀-par-válido')).toBe('😀-par-válido');
  });
});

describe('hashPassword: senha de 8 a 200 caracteres (passwordSchema)', () => {
  it.each([
    ['7 caracteres', 'a'.repeat(7), 'Senha deve ter pelo menos 8 caracteres'],
    ['201 caracteres', 'a'.repeat(201), 'Senha deve ter no máximo 200 caracteres'],
    // 7 pontos de código em 14 unidades UTF-16: a contagem é por ponto de código
    ['7 emojis', '😀'.repeat(7), 'Senha deve ter pelo menos 8 caracteres'],
  ])('recusa %s', async (_label, plain, message) => {
    await expect(hashPassword(plain, { cost: CHEAP })).rejects.toThrow(new RangeError(message));
  });

  it.each([
    ['8 caracteres', 'a'.repeat(8)],
    ['200 caracteres', 'a'.repeat(200)],
    ['200 emojis (400 unidades UTF-16)', '😀'.repeat(200)],
  ])('aceita %s', async (_label, plain) => {
    expect(await verifyPassword(plain, await hashPassword(plain, { cost: CHEAP }))).toBe(true);
  });

  it.each([
    ['8 NULs', '\u0000'.repeat(8)],
    ['NUL no fim', 'senha-secreta\u0000'],
    ['NUL no começo', '\u0000senha-secreta'],
    ['NUL no meio de 200 caracteres', `${'a'.repeat(100)}\u0000${'a'.repeat(99)}`],
  ])('recusa senha com U+0000: %s', async (_label, plain) => {
    await expect(hashPassword(plain, { cost: CHEAP })).rejects.toThrow(new RangeError('Senha contém um caractere inválido'));
  });

  it('recusa custo fora dos limites, inclusive memória acima de SCRYPT_MAXMEM', async () => {
    for (const cost of [{ logN: 9, r: 8, p: 1 }, { logN: 16, r: 8, p: 1 }, { logN: 15, r: 8, p: 0 }, { logN: 10.5, r: 8, p: 1 }])
      await expect(hashPassword(PASSWORD, { cost })).rejects.toThrow(RangeError);
  });
});

describe('U+0000 e o preenchimento com zeros do HMAC (regressão da Property 5)', () => {
  // Não remova a recusa do NUL em `hashPassword` e `verifyPassword`: este é o motivo.
  it('o scrypt sozinho dá a mesma chave para senhas que só diferem por NULs no fim (até 64 bytes)', () => {
    const salt = Buffer.alloc(16, 1);
    const kdf = (plain: string) => scryptSync(Buffer.from(plain, 'utf8'), salt, 32, { N: 2 ** 10, r: 8, p: 1 });
    expect(kdf('senha-secreta\u0000').equals(kdf('senha-secreta'))).toBe(true);
    expect(kdf('\u0000'.repeat(7)).equals(kdf('\u0000'.repeat(8)))).toBe(true);
    // Acima de 64 bytes o HMAC usa o SHA-256 da senha, e o NUL a mais muda a chave
    expect(kdf(`${'a'.repeat(64)}\u0000`).equals(kdf('a'.repeat(64)))).toBe(false);
  });

  it('a senha certa com NULs no fim não entra, mesmo dando a chave gravada', async () => {
    const stored = await hashPassword(PASSWORD);
    const { salt, key } = fields(stored);
    const derived = (plain: string) =>
      scryptSync(plain, Buffer.from(salt, 'base64'), 32, { N: 2 ** 15, r: 8, p: 1, maxmem: SCRYPT_MAXMEM });
    for (const withNul of [`${PASSWORD}\u0000`, `${PASSWORD}\u0000\u0000\u0000`]) {
      expect(derived(withNul).equals(Buffer.from(key, 'base64')), JSON.stringify(withNul)).toBe(true);
      expect(await verifyPassword(withNul, stored), JSON.stringify(withNul)).toBe(false);
    }
    expect(await verifyPassword(PASSWORD, stored)).toBe(true);
  });

  it('senha com NUL devolve false contra qualquer hash, inclusive o fictício e null', async () => {
    const stored = await hashPassword(PASSWORD, { cost: CHEAP });
    for (const hash of [stored, DUMMY_PASSWORD_HASH, null, 'lixo'])
      for (const plain of ['\u0000', `\u0000${PASSWORD}`, `${PASSWORD}\u0000`])
        expect(await verifyPassword(plain, hash), `${JSON.stringify(plain)} / ${hash}`).toBe(false);
  });
});

describe('verifyPassword com hash malformado ou desconhecido', () => {
  it('devolve false sem lançar', async () => {
    const valid = await hashPassword(PASSWORD);
    const { salt, key } = fields(valid);
    // Mesmos 16 bytes, grafia não canônica: o último caractere muda só bits descartados
    const lastSalt = salt.charAt(21);
    const loose = `${salt.slice(0, 21)}${B64.charAt(B64.indexOf(lastSalt) + 1)}==`;
    expect(Buffer.from(loose, 'base64').equals(Buffer.from(salt, 'base64'))).toBe(true);
    const short = (bytes: number) => Buffer.alloc(bytes, 7).toString('base64');

    const malformed: (string | null | undefined)[] = [
      null,
      undefined,
      '',
      'scrypt',
      `scrypt$15$8$1$${salt}`,
      `${valid}$`,
      `${valid}$extra`,
      `${valid} `,
      ` ${valid}`,
      `SCRYPT$15$8$1$${salt}$${key}`,
      `scrypt$015$8$1$${salt}$${key}`,
      `scrypt$+15$8$1$${salt}$${key}`,
      `scrypt$15.0$8$1$${salt}$${key}`,
      `scrypt$9$8$1$${salt}$${key}`,
      `scrypt$16$8$1$${salt}$${key}`, // 128 MiB, acima de SCRYPT_MAXMEM
      `scrypt$15$8$0$${salt}$${key}`,
      `scrypt$15$0$1$${salt}$${key}`,
      `scrypt$15$8$1$${loose}$${key}`,
      `scrypt$15$8$1$${salt.slice(0, 22)}$${key}`, // sem `==`
      `scrypt$15$8$1$${short(15)}$${key}`,
      `scrypt$15$8$1$${salt}$${short(31)}`,
      `scrypt$15$8$1$${salt}$${Buffer.from(key, 'base64').toString('base64url')}`,
      `scrypt$15$8$1$${salt}$${key.slice(0, 20)}*${key.slice(21)}`,
    ];
    for (const stored of malformed) expect(await verifyPassword(PASSWORD, stored), String(stored)).toBe(false);
  });

  it('esquema desconhecido (outra versão, bcrypt do Pastoreio, argon2) devolve false', async () => {
    const { logN, r, p, salt, key } = fields(await hashPassword(PASSWORD));
    const unknown = [
      `scrypt2$${logN}$${r}$${p}$${salt}$${key}`,
      `scrypt$v1$N=32768,r=8,p=1$${salt}$${key}`,
      '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy',
      `$argon2id$v=19$m=65536,t=3,p=4$${salt}$${key}`,
    ];
    for (const stored of unknown) expect(await verifyPassword(PASSWORD, stored), stored).toBe(false);
  });
});

describe('hash fictício (e-mail inexistente)', () => {
  it('tem o formato e o custo de produção e nunca confere', async () => {
    expect(DUMMY_PASSWORD_HASH).toMatch(PRODUCTION_FORMAT);
    expect(needsRehash(DUMMY_PASSWORD_HASH)).toBe(false);
    for (const plain of [PASSWORD, '', 'qualquer-coisa-123']) {
      expect(await verifyAgainstDummy(plain)).toBe(false);
      expect(await verifyPassword(plain, DUMMY_PASSWORD_HASH)).toBe(false);
    }
  });

  it('e-mail inexistente, usuário sem senha e hash malformado custam um scrypt de produção', async () => {
    const stored = await hashPassword(PASSWORD);
    const elapsed = async (run: () => Promise<boolean>) => {
      const start = performance.now();
      expect(await run()).toBe(false);
      return performance.now() - start;
    };
    const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[xs.length >> 1] ?? 0;
    const paths = [
      { label: 'verifyAgainstDummy', run: () => verifyAgainstDummy(PASSWORD) },
      { label: 'hash null', run: () => verifyPassword(PASSWORD, null) },
      { label: 'hash malformado', run: () => verifyPassword(PASSWORD, 'lixo') },
      { label: 'senha com NUL', run: () => verifyPassword(`${PASSWORD}\u0000`, stored) },
    ].map((path) => ({ ...path, times: [] as number[] }));
    const real: number[] = [];
    // Rodadas intercaladas: um pico de carga da máquina atinge todos os caminhos, não só um deles
    for (let round = 0; round < 3; round++) {
      real.push(await elapsed(() => verifyPassword('senha-errada-123', stored)));
      for (const path of paths) path.times.push(await elapsed(path.run));
    }
    // Sem scrypt, o caminho leva menos de 1 ms; com o custo de produção, perto de 100 ms.
    // Um quarto da mediana real separa os dois casos e tolera a variação de uma máquina carregada.
    const floor = median(real) / 4;
    for (const path of paths) expect(median(path.times), path.label).toBeGreaterThanOrEqual(floor);
  }, 60_000);
});

describe('needsRehash e limites de custo', () => {
  it('pede novo hash para custo diferente do atual ou hash inválido', async () => {
    expect(needsRehash(await hashPassword(PASSWORD))).toBe(false);
    expect(needsRehash(await hashPassword(PASSWORD, { cost: CHEAP }))).toBe(true);
    expect(needsRehash(await hashPassword(PASSWORD, { cost: { logN: 15, r: 8, p: 2 } }))).toBe(true);
    expect(needsRehash('$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy')).toBe(true);
    expect(needsRehash('')).toBe(true);
  });

  it('o custo de produção pede mais que os 32 MiB padrão do Node e cabe em SCRYPT_MAXMEM', () => {
    expect(scryptMemory(SCRYPT_COST)).toBe(33_557_504);
    expect(scryptMemory(SCRYPT_COST)).toBeGreaterThan(32 * 1024 * 1024);
    expect(isSupportedCost(SCRYPT_COST)).toBe(true);
    expect(isSupportedCost({ logN: 16, r: 8, p: 1 })).toBe(false);
  });
});
