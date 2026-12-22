import { describe, expect, it } from 'vitest';
import { classifyRows } from './classify';
import { selectForImport } from './select';

// Linhas: 0 válida, 1 inválida, 2 duplicada do workflow, 3 válida, 4 duplicada da linha 0.
const rows = classifyRows(
  [
    { name: 'Ana', phone: '11988887777' },
    { name: '', phone: '11911112222' },
    { name: 'Bia', phone: '1133334444' },
    { name: 'Caio', phone: '21977776666' },
    { name: 'Ana', phone: '(11) 98888-7777' },
  ],
  new Set(['1133334444']),
);

describe('selectForImport', () => {
  it('cria só as válidas e conta duplicados e inválidas como ignorados', () => {
    const { toCreate, summary } = selectForImport(rows, false);
    expect(toCreate.map((r) => r.index)).toEqual([0, 3]);
    expect(summary).toEqual({ total: 5, created: 2, skipped: { invalid: 1, duplicate: 2 } });
  });

  it('inclui os duplicados na ordem do arquivo quando o Gestor escolhe', () => {
    const { toCreate, summary } = selectForImport(rows, true);
    expect(toCreate.map((r) => r.index)).toEqual([0, 2, 3, 4]);
    expect(summary).toEqual({ total: 5, created: 4, skipped: { invalid: 1, duplicate: 0 } });
  });

  it('nunca inclui linhas inválidas', () => {
    const allInvalid = classifyRows([{ name: '', phone: '' }, { name: 'Ana', phone: '123' }], new Set());
    expect(selectForImport(allInvalid, true)).toEqual({
      toCreate: [],
      summary: { total: 2, created: 0, skipped: { invalid: 2, duplicate: 0 } },
    });
  });

  it('devolve tudo zerado para lista vazia', () => {
    expect(selectForImport([], false)).toEqual({
      toCreate: [],
      summary: { total: 0, created: 0, skipped: { invalid: 0, duplicate: 0 } },
    });
  });
});
