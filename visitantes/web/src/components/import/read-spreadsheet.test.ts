// Leitura da planilha no navegador (Req. 12.2–12.5): CSV com vírgula, com ponto e vírgula e BOM, em
// Windows-1252; XLSX de várias abas (só a primeira vale); colunas ausentes; limites de linhas e de
// tamanho; linhas vazias e números de linha.
import { IMPORT_LIMIT_MESSAGE, IMPORT_LIMITS } from '@visitantes/shared/import/limits';
import { describe, expect, it, vi } from 'vitest';
import { buildXlsx } from '../../test/xlsx';
import { decodeCsv, detectDelimiter, READ_MESSAGES, readSpreadsheet, toImportRows, XLSX_MIME } from './read-spreadsheet';

const utf8 = (text: string) => new TextEncoder().encode(text);
const csvFile = (content: string | Uint8Array<ArrayBuffer>, name = 'visitantes.csv') =>
  new File([typeof content === 'string' ? utf8(content) : content], name, { type: 'text/csv' });
const xlsxFile = (bytes: Uint8Array<ArrayBuffer>, name = 'visitantes.xlsx') => new File([bytes], name, { type: XLSX_MIME });

describe('readSpreadsheet: CSV', () => {
  it('lê CSV com vírgula, aspas e linhas vazias, guardando o número da linha da planilha', async () => {
    const csv = 'nome,telefone,endereço\nAna Souza,(11) 98888-7777,"Rua A, 10"\n\n  Bia  ,21999990000,\n';
    expect(await readSpreadsheet(csvFile(csv))).toEqual({
      ok: true,
      rows: [
        { name: 'Ana Souza', phone: '(11) 98888-7777', address: 'Rua A, 10' },
        { name: 'Bia', phone: '21999990000' },
      ],
      lines: [2, 4],
    });
  });

  it('lê CSV do Excel brasileiro: ponto e vírgula, BOM, CRLF, cabeçalho com maiúsculas e linha só de separadores', async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('Nome;Telefone;Endereço;Obs\r\nJoão;11 98888-7777;Rua B, 20;x\r\n;;;\r\nZé;21 99999-0000;;\r\n')]);
    expect(await readSpreadsheet(csvFile(bytes))).toEqual({
      ok: true,
      rows: [
        { name: 'João', phone: '11 98888-7777', address: 'Rua B, 20' },
        { name: 'Zé', phone: '21 99999-0000' },
      ],
      lines: [2, 4],
    });
  });

  it('lê como Windows-1252 o CSV que não é UTF-8 (o "CSV separado por vírgulas" do Excel)', async () => {
    const latin1 = new Uint8Array([...'nome;telefone\nJo'].map((c) => c.charCodeAt(0)).concat([0xe3], [...'o;11988887777'].map((c) => c.charCodeAt(0))));
    expect(await readSpreadsheet(csvFile(latin1))).toMatchObject({ ok: true, rows: [{ name: 'João', phone: '11988887777' }] });
    expect(decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]))).toBe('A');
    expect(decodeCsv(new Uint8Array([0xff, 0xfe, 0x41, 0x00]))).toBe('A');
  });

  it('escolhe o separador pelo cabeçalho, ignorando o que está entre aspas', () => {
    expect(detectDelimiter('nome,telefone,endereço\nAna;1;2')).toBe(',');
    expect(detectDelimiter('\n"nome, completo";telefone;endereço')).toBe(';');
    expect(detectDelimiter('nome\ttelefone')).toBe('\t');
    expect(detectDelimiter('')).toBe(',');
  });
});

describe('readSpreadsheet: XLSX', () => {
  it('lê só a primeira aba e converte números em texto', async () => {
    const bytes = buildXlsx([
      {
        name: 'Visitantes',
        rows: [
          ['Nome', 'Telefone', 'Endereço'],
          ['Ana', 11988887777, 'Rua A'],
          [null, null, null],
          ['Bia', '21 99999-0000', null],
        ],
      },
      { name: 'Outra aba', rows: [['nome', 'telefone'], ['Zé', 11911112222]] },
    ]);
    expect(await readSpreadsheet(xlsxFile(bytes))).toEqual({
      ok: true,
      rows: [
        { name: 'Ana', phone: '11988887777', address: 'Rua A' },
        { name: 'Bia', phone: '21 99999-0000' },
      ],
      lines: [2, 4],
    });
  });

  it('não procura as colunas nas outras abas', async () => {
    const bytes = buildXlsx([
      { name: 'Resumo', rows: [['Total'], [3]] },
      { name: 'Visitantes', rows: [['nome', 'telefone'], ['Ana', 11988887777]] },
    ]);
    expect(await readSpreadsheet(xlsxFile(bytes))).toEqual({ ok: false, message: 'Colunas obrigatórias ausentes: nome, telefone' });
  });

  it('recusa arquivo que não é XLSX de verdade e o .xls antigo', async () => {
    expect(await readSpreadsheet(xlsxFile(utf8('nome,telefone\nAna,1')))).toEqual({ ok: false, message: READ_MESSAGES.unreadable });
    expect(await readSpreadsheet(new File([utf8('x')], 'antigo.xls'))).toEqual({ ok: false, message: READ_MESSAGES.xls });
    expect(await readSpreadsheet(new File([utf8('x')], 'notas.txt', { type: 'text/plain' }))).toEqual({
      ok: false,
      message: READ_MESSAGES.unsupported,
    });
  });
});

describe('limites e colunas', () => {
  it('lista as colunas obrigatórias ausentes', async () => {
    expect(await readSpreadsheet(csvFile('nome,email\nAna,ana@x.org'))).toEqual({
      ok: false,
      message: 'Colunas obrigatórias ausentes: telefone',
    });
    expect(toImportRows([])).toEqual({ ok: false, message: 'Colunas obrigatórias ausentes: nome, telefone' });
    expect(toImportRows([['nome', 'telefone'], ['', '']])).toEqual({ ok: false, message: READ_MESSAGES.noRows });
  });

  it('aceita 2.000 linhas de dados (sem contar as vazias) e recusa 2.001', async () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `Pessoa ${i},219${String(i).padStart(8, '0')}`);
    const ok = await readSpreadsheet(csvFile(['nome,telefone', ...lines(IMPORT_LIMITS.maxRows), '', ',', ''].join('\n')));
    expect(ok.ok && ok.rows.length).toBe(2000);
    expect(ok.ok && ok.lines.at(-1)).toBe(2001);
    expect(await readSpreadsheet(csvFile(['nome,telefone', ...lines(IMPORT_LIMITS.maxRows + 1)].join('\n')))).toEqual({
      ok: false,
      message: IMPORT_LIMIT_MESSAGE,
    });
  });

  it('recusa arquivo acima de 5 MB sem ler o conteúdo', async () => {
    const big = csvFile(new Uint8Array(IMPORT_LIMITS.maxBytes + 1));
    const read = vi.spyOn(big, 'arrayBuffer');
    expect(await readSpreadsheet(big)).toEqual({ ok: false, message: IMPORT_LIMIT_MESSAGE });
    expect(read).not.toHaveBeenCalled();
  });
});
