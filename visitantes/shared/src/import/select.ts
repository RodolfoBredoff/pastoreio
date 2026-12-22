// Escolha das linhas que viram Visitantes e resumo da importação
// (Req. 12.9–12.12). Linhas inválidas nunca entram. Duplicados entram só se o
// Gestor escolheu incluí-los. A ordem do arquivo é mantida.

import type { ClassifiedRow, ImportSelection } from './types';

export function selectForImport(rows: readonly ClassifiedRow[], includeDuplicates: boolean): ImportSelection {
  const toCreate: ClassifiedRow[] = [];
  let invalid = 0;
  let duplicate = 0;
  for (const row of rows) {
    if (row.status === 'invalid') invalid += 1;
    else if (row.status === 'valid' || includeDuplicates) toCreate.push(row);
    else duplicate += 1;
  }
  return {
    toCreate,
    summary: { total: rows.length, created: toCreate.length, skipped: { invalid, duplicate } },
  };
}
