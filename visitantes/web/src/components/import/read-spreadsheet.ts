// Leitura da planilha no navegador (Req. 12.1–12.5; design, "Importação de planilha").
//
// - Tipo: pela extensão (.csv ou .xlsx) e, sem ela, pelo tipo MIME. O `.xls` antigo é recusado com
//   uma mensagem própria.
// - Tamanho: acima de `IMPORT_LIMITS.maxBytes` (5 MB) o arquivo é recusado antes de ser lido.
// - CSV (`papaparse`): os bytes viram texto em UTF-8; o BOM do "CSV UTF-8" do Excel sai. Sem BOM e com
//   bytes que não são UTF-8 válido, o texto é lido como Windows-1252, o "CSV (separado por vírgulas)"
//   do Excel em português. Também aceita UTF-16 com BOM. O separador é escolhido pela primeira linha
//   não vazia (o cabeçalho): o que mais aparece entre `;`, `,` e tabulação, fora de aspas. O `;` é o
//   padrão do Excel no Brasil.
// - XLSX (`read-excel-file/universal-single-thread`): só a primeira aba (Req. 12.2). Essa entrada não
//   cria Web Workers; a `/browser` cria workers em URLs `blob:`, que a CSP do portal
//   (`default-src 'self'`) bloqueia.
// - Células: todas viram texto com `String()` e `trim()` (telefones costumam vir como número no XLSX);
//   vazias viram ''.
// - Linhas totalmente vazias (todas as células vazias) saem antes de contar, em qualquer posição. A
//   primeira linha que sobra é o cabeçalho; `mapHeaders` acha nome, telefone e endereço (Req. 12.3,
//   12.4). Depois do cabeçalho, mais de `IMPORT_LIMITS.maxRows` (2.000) linhas é recusado (Req. 12.5).
// - `lines[i]` é o número da linha da planilha (base 1, o cabeçalho na linha 1 quando a planilha
//   começa nele) de `rows[i]`, para a prévia mostrar a linha que o Gestor vê no Excel. Sem linhas
//   vazias no meio, é `i + 2`. No CSV, um campo entre aspas com quebra de linha continua numa linha
//   só da planilha, como o Excel mostra.
//
// As bibliotecas entram com `import()` só quando um arquivo é lido, então ficam em pedaços separados
// do build, fora do pacote principal e até da página.
import { mapHeaders } from '@visitantes/shared/import/headers';
import { IMPORT_LIMIT_MESSAGE, IMPORT_LIMITS } from '@visitantes/shared/import/limits';
import type { RawRow, RequiredColumn } from '@visitantes/shared/import/types';

export type SpreadsheetKind = 'csv' | 'xlsx';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Valor do `accept` do campo de arquivo. */
export const SPREADSHEET_ACCEPT = `.csv,.xlsx,text/csv,${XLSX_MIME}`;

export const READ_MESSAGES = {
  unsupported: 'Escolha um arquivo .csv ou .xlsx.',
  xls: 'Arquivos .xls não são aceitos. Salve a planilha como .xlsx ou .csv e tente de novo.',
  unreadable: 'Não foi possível ler o arquivo. Confira se é uma planilha .csv ou .xlsx válida.',
  noRows: 'A planilha não tem linhas de dados',
} as const;

/** "Colunas obrigatórias ausentes: nome, telefone" (tabela de erros do design). */
export function missingColumnsMessage(missing: readonly RequiredColumn[]): string {
  return `Colunas obrigatórias ausentes: ${missing.join(', ')}`;
}

export type SpreadsheetRead =
  | { ok: true; rows: RawRow[]; lines: number[] }
  | { ok: false; message: string };

function fail(message: string): SpreadsheetRead {
  return { ok: false, message };
}

/** Tipo do arquivo pela extensão ou pelo MIME; `null` se não for CSV nem XLSX. */
export function spreadsheetKind(file: Pick<File, 'name' | 'type'>): SpreadsheetKind | 'xls' | null {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv')) return 'csv';
  if (name.endsWith('.xlsx')) return 'xlsx';
  if (name.endsWith('.xls')) return 'xls';
  if (file.type === 'text/csv') return 'csv';
  if (file.type === XLSX_MIME) return 'xlsx';
  return null;
}

/** Texto do CSV a partir dos bytes (ver o cabeçalho do arquivo). */
export function decodeCsv(bytes: Uint8Array): string {
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes);
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes);
  else {
    try {
      // O decodificador tira o BOM de UTF-8 sozinho.
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes);
    }
  }
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

const DELIMITERS = [';', ',', '\t'] as const;

/** Separador do CSV pela primeira linha não vazia: o que mais aparece fora de aspas (empate: `;`). */
export function detectDelimiter(text: string): string {
  const header = text.split(/\r\n|\n|\r/).find((line) => line.trim() !== '') ?? '';
  const unquoted = header.replace(/"(?:[^"]|"")*"?/g, '');
  let best: string = ',';
  let bestCount = 0;
  for (const delimiter of DELIMITERS) {
    const count = unquoted.split(delimiter).length - 1;
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

function cellText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim();
}

/**
 * Linhas lidas (células de qualquer tipo, como vêm das bibliotecas) para as linhas da importação:
 * tira as linhas vazias, mapeia o cabeçalho e confere o limite de linhas.
 */
export function toImportRows(sheet: readonly (readonly unknown[])[]): SpreadsheetRead {
  const filled: { line: number; cells: string[] }[] = [];
  sheet.forEach((row, i) => {
    const cells = row.map(cellText);
    if (cells.some((c) => c !== '')) filled.push({ line: i + 1, cells });
  });
  const [header, ...data] = filled;
  const { columns, missing } = mapHeaders(header?.cells ?? []);
  if (missing.length > 0) return fail(missingColumnsMessage(missing));
  if (data.length === 0) return fail(READ_MESSAGES.noRows);
  if (data.length > IMPORT_LIMITS.maxRows) return fail(IMPORT_LIMIT_MESSAGE);

  const at = (cells: readonly string[], index: number | undefined) => (index === undefined ? '' : (cells[index] ?? ''));
  const rows = data.map(({ cells }): RawRow => {
    const address = at(cells, columns.endereco);
    const row: RawRow = { name: at(cells, columns.nome), phone: at(cells, columns.telefone) };
    if (address !== '') row.address = address;
    return row;
  });
  return { ok: true, rows, lines: data.map((r) => r.line) };
}

async function fileBytes(file: Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

async function readCsv(file: Blob): Promise<unknown[][]> {
  const text = decodeCsv(await fileBytes(file));
  const { default: Papa } = await import('papaparse');
  const result = Papa.parse<string[]>(text, {
    delimiter: detectDelimiter(text),
    header: false,
    dynamicTyping: false,
    skipEmptyLines: false,
  });
  return result.data;
}

async function readXlsx(file: Blob): Promise<unknown[][]> {
  const { readSheet } = await import('read-excel-file/universal-single-thread');
  return readSheet(await fileBytes(file), 1);
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
}

/** Lê o arquivo escolhido e devolve as linhas para a prévia, ou a mensagem do problema. */
export async function readSpreadsheet(file: File): Promise<SpreadsheetRead> {
  const kind = spreadsheetKind(file);
  if (kind === 'xls') return fail(READ_MESSAGES.xls);
  if (kind === null) return fail(READ_MESSAGES.unsupported);
  if (file.size > IMPORT_LIMITS.maxBytes) return fail(IMPORT_LIMIT_MESSAGE);
  let sheet: unknown[][];
  try {
    sheet = kind === 'csv' ? await readCsv(file) : await readXlsx(file);
  } catch (error) {
    return fail(errorCode(error) === 'XLS_FILE_NOT_SUPPORTED' ? READ_MESSAGES.xls : READ_MESSAGES.unreadable);
  }
  return toImportRows(sheet);
}
