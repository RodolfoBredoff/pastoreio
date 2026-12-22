// Mapeamento do cabeçalho da planilha (Req. 12.3, 12.4).
//
// Cada célula do cabeçalho é comparada depois de `normalizeHeader`: decomposição
// NFD, remoção das marcas de acento, minúsculas e trim (o trim também remove o
// BOM e o espaço não separável que o Excel às vezes deixa). Só "nome", "telefone"
// e "endereço" são reconhecidas, com o nome exato depois da normalização; as
// demais colunas são ignoradas. Se uma coluna aparece mais de uma vez, vale a
// primeira. Células que não são texto (número, data, vazio) nunca casam.

import type { HeaderMapping, ImportColumn, RequiredColumn } from './types';

export const IMPORT_COLUMNS = ['nome', 'telefone', 'endereco'] as const satisfies readonly ImportColumn[];
export const REQUIRED_COLUMNS = ['nome', 'telefone'] as const satisfies readonly RequiredColumn[];

const MARKS = /\p{M}/gu;

/** Forma comparável de um título de coluna: sem acentos, minúsculas e sem espaços nas bordas. */
export function normalizeHeader(cell: string): string {
  return cell.normalize('NFD').replace(MARKS, '').toLowerCase().trim();
}

function isImportColumn(key: string): key is ImportColumn {
  return (IMPORT_COLUMNS as readonly string[]).includes(key);
}

/**
 * Encontra o índice das colunas conhecidas na primeira linha da planilha e lista
 * as obrigatórias que faltam. Aceita células de qualquer tipo, como vêm do XLSX.
 */
export function mapHeaders(header: readonly unknown[]): HeaderMapping {
  const columns: Record<ImportColumn, number | undefined> = {
    nome: undefined,
    telefone: undefined,
    endereco: undefined,
  };
  header.forEach((cell, i) => {
    if (typeof cell !== 'string') return;
    const key = normalizeHeader(cell);
    if (isImportColumn(key) && columns[key] === undefined) columns[key] = i;
  });
  const missing = REQUIRED_COLUMNS.filter((c) => columns[c] === undefined);
  return { columns, missing };
}
