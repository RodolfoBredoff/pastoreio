import { describe, expect, it } from 'vitest';
import { todayInSaoPaulo } from './dates';
import { cleanName, nameKey } from './names';
import { isValidPhone, normalizePhone } from './phone';
import { whatsappLink } from './whatsapp';

describe('normalizePhone e isValidPhone', () => {
  it('guarda só os dígitos de um telefone com máscara', () => {
    expect(normalizePhone('+55 (11) 98888-7777')).toBe('5511988887777');
    expect(normalizePhone('sem número')).toBe('');
  });

  it('aceita de 10 a 13 dígitos e recusa texto que não é só dígitos', () => {
    expect(isValidPhone('1133334444')).toBe(true);
    expect(isValidPhone('5511988887777')).toBe(true);
    expect(isValidPhone('113333444')).toBe(false);
    expect(isValidPhone('55119888877771')).toBe(false);
    expect(isValidPhone('(11) 3333-4444')).toBe(false);
  });
});

describe('whatsappLink', () => {
  it('prefixa 55 em números de 10 ou 11 dígitos e mantém os de 12 ou 13', () => {
    expect(whatsappLink('11988887777')).toBe('https://wa.me/5511988887777');
    expect(whatsappLink('1133334444')).toBe('https://wa.me/551133334444');
    expect(whatsappLink('351912345678')).toBe('https://wa.me/351912345678');
    expect(whatsappLink('(11) 98888-7777')).toBe('https://wa.me/5511988887777');
  });

  it('devolve null para telefone fora do formato', () => {
    expect(whatsappLink('12345')).toBeNull();
    expect(whatsappLink('')).toBeNull();
  });
});

describe('nameKey e cleanName', () => {
  it('ignora maiúsculas, espaços nas bordas e espaços repetidos, mas mantém acentos', () => {
    expect(nameKey('  Jovens\t  ADULTOS ')).toBe('jovens adultos');
    expect(nameKey('Páscoa')).not.toBe(nameKey('Pascoa'));
    // "é" composto (NFC) e decomposto (NFD) dão a mesma chave.
    expect(nameKey('Jos\u00e9')).toBe(nameKey('Jose\u0301'));
  });

  it('corta no limite sem partir emoji e sem deixar espaço no fim', () => {
    expect(cleanName('  Ana   Maria  ', 120)).toBe('Ana Maria');
    expect(cleanName('Ana Maria', 4)).toBe('Ana');
    expect(cleanName('ab😀', 3)).toBe('ab');
  });
});

describe('todayInSaoPaulo', () => {
  it('usa a data do calendário de São Paulo (UTC-3)', () => {
    expect(todayInSaoPaulo(new Date('2026-01-01T02:59:59Z'))).toBe('2025-12-31');
    expect(todayInSaoPaulo(new Date('2026-01-01T03:00:00Z'))).toBe('2026-01-01');
  });

  it('respeita o horário de verão antigo (UTC-2 em jan/2019)', () => {
    expect(todayInSaoPaulo(new Date('2019-01-01T02:30:00Z'))).toBe('2019-01-01');
  });

  it('lança erro para data inválida', () => {
    expect(() => todayInSaoPaulo(new Date('x'))).toThrow(RangeError);
  });
});
