import { describe, expect, it } from 'vitest';
import { tokenFromHash } from './auth-token';

const TOKEN = 'Ab3_-xYz0123456789abcdefghijklmnopqrstuvwxy'; // base64url, como o da API

describe('tokenFromHash', () => {
  it('lê o token de #t=, com ou sem o #, e ignora outros parâmetros', () => {
    expect(tokenFromHash(`#t=${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash(`t=${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash(`#x=1&t=${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash(`#t=${'a'.repeat(16)}`)).toBe('a'.repeat(16));
    expect(tokenFromHash(`#t=${'a'.repeat(128)}`)).toBe('a'.repeat(128));
  });

  it.each(['', '#', '#t=', '#x=abc', '#t=curto', `#t=${'a'.repeat(129)}`, `#t=${TOKEN}%2B`, `#t=${TOKEN}=`, `#${TOKEN}`])(
    'devolve null para %j',
    (hash) => {
      expect(tokenFromHash(hash)).toBeNull();
    },
  );
});
