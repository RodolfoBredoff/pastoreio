import { describe, expect, it } from 'vitest';
import { emailKey } from './email';

describe('emailKey', () => {
  it('ignora espaços nas bordas e maiúsculas', () => {
    expect(emailKey('  Ana.Souza@Igreja.ORG\t')).toBe('ana.souza@igreja.org');
    expect(emailKey('ana.souza@igreja.org')).toBe('ana.souza@igreja.org');
  });

  it('"é" composto (NFC) e decomposto (NFD) dão a mesma chave', () => {
    expect(emailKey('Jos\u00e9@igreja.org')).toBe(emailKey('JOSE\u0301@igreja.org'));
    expect(emailKey('JOSE\u0301@igreja.org')).toBe('jos\u00e9@igreja.org');
  });

  it('não faz case folding completo: "ß" e "ss" continuam diferentes', () => {
    expect(emailKey('Straße@x.de')).toBe('straße@x.de');
    expect(emailKey('Straße@x.de')).not.toBe(emailKey('STRASSE@x.de'));
  });

  it('é idempotente, inclusive quando a minúscula tem mais caracteres que a entrada', () => {
    const key = emailKey('\u0130rem@x.com');
    expect(key).toBe('i\u0307rem@x.com');
    expect(Array.from(key)).toHaveLength(Array.from('\u0130rem@x.com').length + 1);
    expect(emailKey(key)).toBe(key);
  });

  it('não confere o formato e mantém espaços do meio', () => {
    expect(emailKey('sem arroba ')).toBe('sem arroba');
    expect(emailKey('   ')).toBe('');
  });
});
