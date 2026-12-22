import { describe, expect, it } from 'vitest';
import { filterBoard, type BoardCard } from './board-filter';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-20T12:00:00.000Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * DAY);

const open5 = { kind: 'open', expectedDays: 5 } as const;

const cards: BoardCard[] = [
  { id: '1', fullName: 'João  da Silva', responsibleId: 'u1', tagIds: ['jovens'], stageEnteredAt: daysAgo(10), stage: open5 },
  { id: '2', fullName: 'Maria Souza', responsibleId: 'u2', tagIds: ['casais', 'jovens'], stageEnteredAt: daysAgo(1), stage: open5 },
  { id: '3', fullName: 'Ana Conceição', responsibleId: null, tagIds: [], stageEnteredAt: daysAgo(30), stage: { kind: 'done', expectedDays: 5 } },
];

const ids = (list: BoardCard[]) => list.map((c) => c.id);

describe('filterBoard', () => {
  it('sem filtros devolve todos os cards na mesma ordem', () => {
    expect(ids(filterBoard(cards, {}, now))).toEqual(['1', '2', '3']);
    expect(ids(filterBoard(cards, { name: '   ', tagIds: [] }, now))).toEqual(['1', '2', '3']);
  });

  it('busca por nome sem diferença de maiúsculas, acentos e espaços', () => {
    expect(ids(filterBoard(cards, { name: '  JOAO   DA ' }, now))).toEqual(['1']);
    expect(ids(filterBoard(cards, { name: 'conceicao' }, now))).toEqual(['3']);
  });

  it('filtra por qualquer uma das tags escolhidas', () => {
    expect(ids(filterBoard(cards, { tagIds: ['casais'] }, now))).toEqual(['2']);
    expect(ids(filterBoard(cards, { tagIds: ['jovens', 'outra'] }, now))).toEqual(['1', '2']);
  });

  it('filtra por Responsável, incluindo os sem Responsável', () => {
    expect(ids(filterBoard(cards, { responsibleId: 'u2' }, now))).toEqual(['2']);
    expect(ids(filterBoard(cards, { responsibleId: null }, now))).toEqual(['3']);
  });

  it('mostra só os atrasados', () => {
    expect(ids(filterBoard(cards, { onlyOverdue: true }, now))).toEqual(['1']);
    expect(ids(filterBoard(cards, { onlyOverdue: false }, now))).toEqual(['1', '2', '3']);
  });

  it('combina os filtros ativos', () => {
    expect(ids(filterBoard(cards, { tagIds: ['jovens'], onlyOverdue: true }, now))).toEqual(['1']);
    expect(ids(filterBoard(cards, { tagIds: ['jovens'], responsibleId: 'u1', name: 'maria' }, now))).toEqual([]);
  });

  it('preserva o tipo dos cards recebidos', () => {
    const rich = cards.map((c) => ({ ...c, phone: '11999990000' }));
    const result = filterBoard(rich, { responsibleId: 'u1' }, now);
    expect(result[0]?.phone).toBe('11999990000');
  });
});
