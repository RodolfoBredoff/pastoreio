// Hash de senha (Req. 3.2, 3.7, 3.8; design, "Autenticação").
//
// Formato de `users.password_hash` (83 caracteres com o custo padrão; a coluna é varchar(200)):
//
//   scrypt$<log2 N>$<r>$<p>$<sal>$<chave>
//   scrypt$15$8$1$<16 bytes em base64>$<32 bytes em base64>
//
// - O primeiro campo identifica o esquema e a versão do formato. Qualquer outro valor é desconhecido
//   e `verifyPassword` devolve false. Um formato futuro deve usar outro identificador (por exemplo
//   `scrypt2` ou `argon2id`), e o `$2a$`/`$2b$` do bcrypt do Pastoreio também cai aqui.
// - log2 N, r e p em decimal, sem sinal, espaços nem zeros à esquerda. A verificação usa sempre o
//   custo gravado no próprio hash. Um hash novo usa `SCRYPT_COST` (N=2^15, r=8, p=1).
// - Sal de 16 bytes e chave de 32 bytes em base64 padrão (RFC 4648, seção 4: `+`, `/` e `=` no fim),
//   na forma canônica que `Buffer#toString('base64')` produz. Outro tamanho ou outra grafia é malformado.
//
// A leitura é estrita e nunca lança: hash malformado, de esquema desconhecido ou com custo fora de
// `isSupportedCost` vale como senha errada. Nesses casos, e com `null` (usuário convidado, sem senha),
// a verificação ainda calcula o scrypt contra o hash fictício, para custar o mesmo que uma senha errada.
//
// Antes do scrypt, a senha passa por `canonicalPassword`: metades soltas de pares substitutos (UTF-16
// inválido) viram U+FFFD, como já aconteceria na conversão para UTF-8, e o texto é normalizado em NFC,
// como no perfil OpaqueString da RFC 8265. Assim "ç" digitado como um caractere (U+00E7) ou como
// "c" + cedilha combinante (U+0063 U+0327) é a mesma senha, seja qual for o teclado ou o sistema.
// NFKC ficou de fora porque também troca caracteres de compatibilidade (ligaduras, largura total,
// sobrescritos) que a pessoa digitou de propósito.
//
// U+0000 (NUL) não pode estar em senha nenhuma. O scrypt usa PBKDF2-HMAC-SHA256, e o HMAC completa
// com zeros toda chave de até 64 bytes. Por isso "senha-secreta" e "senha-secreta\0" (ou "\0" × 8 e
// "\0" × 7) derivam a mesma chave, e a senha com NUL no fim entraria na conta da outra (ver o teste
// de regressão em password.test.ts). Em UTF-8, só o U+0000 gera o byte 0, então basta recusar esse
// caractere nos dois lados: `hashPassword` não aceita (RangeError do `passwordSchema`) e
// `verifyPassword` devolve false para senha com NUL, depois de calcular o hash fictício, para custar
// o mesmo que uma senha errada.
//
// Usuários migrados do Pastoreio: a v1 guarda bcrypt (bcryptjs, custo 10, e `crypt(..., gen_salt('bf'))`
// do pgcrypto). A migração não copia senhas: todos entram como `invited` e sem senha (design, "Migração";
// Req. 14.3), e definem uma senha nova pelo convite. Não há compatibilidade com bcrypt.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { hasNul, parseInput, passwordSchema } from '@visitantes/shared/validation';

/** Custo do scrypt: N = 2^logN. */
export type ScryptCost = { readonly logN: number; readonly r: number; readonly p: number };

/** Custo dos hashes novos (design): N=2^15, r=8, p=1. Cerca de 32 MiB e 70 ms por cálculo. */
export const SCRYPT_COST: ScryptCost = Object.freeze({ logN: 15, r: 8, p: 1 });

export const SALT_BYTES = 16;
/** Tamanho da chave derivada (design): 32 bytes, o mesmo do SHA-256 usado pelo PBKDF2 interno do scrypt. */
export const KEY_BYTES = 32;

/**
 * `maxmem` passado ao scrypt. O padrão do Node (32 MiB) não basta para N=2^15 e r=8, que pede
 * 128·r·(N+2+p) = 33.557.504 bytes. Subir o custo para N=2^16 exige aumentar este limite.
 */
export const SCRYPT_MAXMEM = 64 * 1024 * 1024;

const SCHEME = 'scrypt';

/** Faixas aceitas na leitura de um hash e na opção `cost`. A memória ainda precisa caber em `SCRYPT_MAXMEM`. */
const COST_RANGE = { logN: [10, 20], r: [1, 32], p: [1, 16] } as const;

/** Decimal sem sinal e sem zeros à esquerda. */
const DECIMAL = /^[1-9][0-9]{0,2}$/;

/** Memória que o OpenSSL reserva para o scrypt: 128·r·(N+2) do vetor V mais 128·r·p do bloco B. */
export function scryptMemory(cost: ScryptCost): number {
  return 128 * cost.r * (2 ** cost.logN + 2 + cost.p);
}

/** Custo que este módulo aceita: inteiros dentro de `COST_RANGE` e memória até `SCRYPT_MAXMEM`. */
export function isSupportedCost(cost: ScryptCost): boolean {
  const inRange = (value: number, [min, max]: readonly [number, number]) =>
    Number.isInteger(value) && value >= min && value <= max;
  return (
    inRange(cost.logN, COST_RANGE.logN) &&
    inRange(cost.r, COST_RANGE.r) &&
    inRange(cost.p, COST_RANGE.p) &&
    scryptMemory(cost) <= SCRYPT_MAXMEM
  );
}

/**
 * Texto que vai para o scrypt (em UTF-8): UTF-16 inválido trocado por U+FFFD e normalização NFC.
 * Duas senhas são a mesma quando têm o mesmo `canonicalPassword`.
 */
export function canonicalPassword(plain: string): string {
  return Buffer.from(plain, 'utf8').toString('utf8').normalize('NFC');
}

export type HashOptions = {
  /**
   * Custo do hash. Padrão: `SCRYPT_COST`. Outro valor é só para testes (as fábricas usam um custo
   * baixo para ficarem rápidas); a verificação sempre usa o custo gravado no hash.
   */
  cost?: ScryptCost;
};

/**
 * Hash novo no formato `scrypt$15$8$1$<sal>$<chave>`, com sal aleatório de 16 bytes.
 * Recusa (RangeError, com a mensagem de `passwordSchema`) senha com U+0000 ou fora de 8 a 200
 * caracteres, contados em pontos de código antes da normalização, como nas rotas de convite e
 * redefinição (Req. 3.8).
 */
export async function hashPassword(plain: string, options: HashOptions = {}): Promise<string> {
  const checked = parseInput(passwordSchema, plain);
  if (!checked.ok) throw new RangeError(checked.message);
  const cost = options.cost ?? SCRYPT_COST;
  if (!isSupportedCost(cost)) throw new RangeError('Custo do scrypt fora dos limites aceitos');
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(plain, salt, cost, KEY_BYTES);
  return formatHash(cost, salt, key);
}

/**
 * `true` se `plain` é a senha de `stored`. Compara com `timingSafeEqual`, usando o custo e o sal
 * gravados no hash. Senha com U+0000 (que nenhum hash pode ter, ver o cabeçalho) e hash `null`,
 * malformado ou de esquema desconhecido devolvem false, depois de calcular o hash fictício, para que
 * todas as falhas levem o mesmo tempo.
 */
export async function verifyPassword(plain: string, stored: string | null | undefined): Promise<boolean> {
  if (hasNul(plain)) return verifyAgainstDummy(plain);
  const parsed = typeof stored === 'string' ? parseHash(stored) : null;
  if (parsed === null) return verifyAgainstDummy(plain);
  return matches(plain, parsed);
}

/**
 * `true` se o hash deve ser refeito com `SCRYPT_COST` na próxima vez que a senha for conhecida
 * (login com sucesso): hash malformado, de outro esquema ou com outro custo.
 */
export function needsRehash(stored: string): boolean {
  const parsed = parseHash(stored);
  if (parsed === null) return true;
  const { logN, r, p } = parsed.cost;
  return logN !== SCRYPT_COST.logN || r !== SCRYPT_COST.r || p !== SCRYPT_COST.p;
}

// ---------------------------------------------------------------------------
// Hash fictício (Req. 3.2)
// ---------------------------------------------------------------------------

/**
 * Hash bem formado, com `SCRYPT_COST`, sal e chave aleatórios gerados a cada partida a frio. Não vem
 * de senha nenhuma, então nenhuma senha confere (chance de 2^-256), e montá-lo não custa um scrypt.
 */
export const DUMMY_PASSWORD_HASH = formatHash(SCRYPT_COST, randomBytes(SALT_BYTES), randomBytes(KEY_BYTES));

/** Falha na carga do módulo se `SCRYPT_COST` sair das faixas aceitas, em vez de falhar no login. */
const DUMMY = parseHash(DUMMY_PASSWORD_HASH) ?? fail('SCRYPT_COST fora dos limites aceitos por parseHash');

/**
 * Para o login com e-mail inexistente: calcula o scrypt de `plain` contra o hash fictício, com o mesmo
 * custo de uma verificação real, e devolve sempre false, qualquer que seja o resultado da comparação.
 */
export async function verifyAgainstDummy(plain: string): Promise<false> {
  await matches(plain, DUMMY);
  return false;
}

// ---------------------------------------------------------------------------
// Formato
// ---------------------------------------------------------------------------

type ParsedHash = { cost: ScryptCost; salt: Buffer; key: Buffer };

function formatHash(cost: ScryptCost, salt: Buffer, key: Buffer): string {
  return [SCHEME, cost.logN, cost.r, cost.p, salt.toString('base64'), key.toString('base64')].join('$');
}

/** Leitura estrita do formato. `null` em qualquer desvio. */
function parseHash(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  if (parts.length !== 6) return null;
  const [scheme, logN, r, p, salt, key] = parts;
  if (scheme !== SCHEME) return null;
  const cost = { logN: decimal(logN), r: decimal(r), p: decimal(p) };
  if (!isSupportedCost(cost)) return null;
  const saltBytes = base64(salt, SALT_BYTES);
  const keyBytes = base64(key, KEY_BYTES);
  if (saltBytes === null || keyBytes === null) return null;
  return { cost, salt: saltBytes, key: keyBytes };
}

/** Inteiro do campo, ou NaN (que `isSupportedCost` recusa). */
function decimal(field: string | undefined): number {
  return field !== undefined && DECIMAL.test(field) ? Number(field) : Number.NaN;
}

/**
 * Bytes de um campo em base64 canônico com o tamanho exato. O decodificador do Node ignora
 * caracteres inválidos e aceita base64url e falta de `=`, então a forma canônica é conferida
 * recodificando.
 */
function base64(field: string | undefined, bytes: number): Buffer | null {
  if (field === undefined) return null;
  const decoded = Buffer.from(field, 'base64');
  return decoded.length === bytes && decoded.toString('base64') === field ? decoded : null;
}

// ---------------------------------------------------------------------------
// scrypt
// ---------------------------------------------------------------------------

async function matches(plain: string, hash: ParsedHash): Promise<boolean> {
  const derived = await deriveKey(plain, hash.salt, hash.cost, hash.key.length);
  return timingSafeEqual(derived, hash.key);
}

/** scrypt assíncrono (pool de threads do libuv), sem bloquear o event loop. */
function deriveKey(plain: string, salt: Buffer, cost: ScryptCost, keylen: number): Promise<Buffer> {
  const password = Buffer.from(canonicalPassword(plain), 'utf8');
  const options = { N: 2 ** cost.logN, r: cost.r, p: cost.p, maxmem: SCRYPT_MAXMEM };
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

function fail(message: string): never {
  throw new Error(message);
}
