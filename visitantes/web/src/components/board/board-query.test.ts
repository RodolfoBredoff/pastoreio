// Workflow e filtros do quadro na URL.
import { describe, expect, it } from 'vitest';
import { hasActiveFilters, NO_FILTERS, readBoardQuery, toBoardFilter, writeBoardQuery, type BoardQuery } from './board-query';

const read = (search: string) => readBoardQuery(new URLSearchParams(search));

describe('readBoardQuery', () => {
  it('sem parâmetros: nenhum workflow escolhido e nenhum filtro', () => {
    expect(read('')).toEqual({ workflowId: null, ...NO_FILTERS });
  });

  it('lê workflow, busca, tags (sem repetir), Responsável e atrasados', () => {
    expect(read('workflow=wf-1&busca=ana+souza&tag=t1&tag=t2&tag=t1&responsavel=u1&atrasados=1')).toEqual({
      workflowId: 'wf-1',
      search: 'ana souza',
      tagIds: ['t1', 't2'],
      responsibleId: 'u1',
      onlyOverdue: true,
    });
  });

  it('"nenhum" é Sem responsável; valores vazios são ignorados', () => {
    expect(read('responsavel=nenhum').responsibleId).toBeNull();
    expect(read('workflow=&responsavel=&tag=&atrasados=0')).toEqual({ workflowId: null, ...NO_FILTERS });
  });
});

describe('writeBoardQuery', () => {
  const query: BoardQuery = { workflowId: 'wf-1', search: 'ana', tagIds: ['t1', 't2'], responsibleId: null, onlyOverdue: true };

  it('ida e volta pela URL dá o mesmo estado', () => {
    expect(readBoardQuery(writeBoardQuery(new URLSearchParams(), query))).toEqual(query);
  });

  it('troca só os parâmetros do quadro e omite filtros vazios', () => {
    const base = new URLSearchParams('outro=x&busca=velha&tag=t9');
    const next = writeBoardQuery(base, { workflowId: 'wf-2', ...NO_FILTERS, search: '   ' });
    expect(next.toString()).toBe('outro=x&workflow=wf-2');
    expect(base.toString()).toBe('outro=x&busca=velha&tag=t9');
  });
});

describe('filtros', () => {
  it('hasActiveFilters ignora busca só com espaços', () => {
    expect(hasActiveFilters(NO_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...NO_FILTERS, search: '  ' })).toBe(false);
    expect(hasActiveFilters({ ...NO_FILTERS, responsibleId: null })).toBe(true);
  });

  it('toBoardFilter só leva o Responsável quando o perfil pode filtrar por ele', () => {
    const f = { ...NO_FILTERS, responsibleId: 'u1' };
    expect(toBoardFilter(f, true).responsibleId).toBe('u1');
    expect('responsibleId' in toBoardFilter(f, false)).toBe(false);
    expect('responsibleId' in toBoardFilter(NO_FILTERS, true)).toBe(false);
  });
});
