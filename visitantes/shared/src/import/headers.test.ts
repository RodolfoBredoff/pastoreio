import { describe, expect, it } from 'vitest';
import { mapHeaders, normalizeHeader } from './headers';

describe('normalizeHeader', () => {
  it('tira acentos, espaços nas bordas, BOM e maiúsculas', () => {
    expect(normalizeHeader('  Endereço ')).toBe('endereco');
    expect(normalizeHeader('Endere\u0063\u0327o')).toBe('endereco');
    expect(normalizeHeader('\uFEFFNOME')).toBe('nome');
    expect(normalizeHeader('\u00a0Telefone\t')).toBe('telefone');
  });
});

describe('mapHeaders', () => {
  it('encontra as três colunas ignorando maiúsculas, acentos e espaços', () => {
    expect(mapHeaders(['  NOME ', 'Telefone', 'ENDEREÇO'])).toEqual({
      columns: { nome: 0, telefone: 1, endereco: 2 },
      missing: [],
    });
  });

  it('ignora outras colunas e aceita endereço ausente', () => {
    expect(mapHeaders(['E-mail', 'telefone', 'Observações', 'nome'])).toEqual({
      columns: { nome: 3, telefone: 1, endereco: undefined },
      missing: [],
    });
  });

  it('lista as obrigatórias que faltam, sem incluir endereço', () => {
    expect(mapHeaders(['Endereco', 'Celular']).missing).toEqual(['nome', 'telefone']);
    expect(mapHeaders(['Nome completo', 'Telefone']).missing).toEqual(['nome']);
    expect(mapHeaders([]).missing).toEqual(['nome', 'telefone']);
  });

  it('usa a primeira ocorrência de uma coluna repetida', () => {
    expect(mapHeaders(['Telefone', 'nome', 'TELEFONE']).columns.telefone).toBe(0);
  });

  it('ignora células que não são texto', () => {
    expect(mapHeaders([null, 5, 'nome', undefined, 'telefone']).columns).toEqual({
      nome: 2,
      telefone: 4,
      endereco: undefined,
    });
  });
});
