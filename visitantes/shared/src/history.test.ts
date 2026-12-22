import { describe, expect, it } from 'vitest';
import { mergeHistory } from './history';
import type { Note, VisitorEvent } from './types';

const note = (id: string, createdAt: string, editedAt: string | null = null): Note => ({
  id,
  visitorId: 'v1',
  authorId: 'u1',
  authorName: 'Ana',
  body: 'Liguei e ela vem domingo',
  isContact: true,
  channel: 'ligacao',
  createdAt: new Date(createdAt),
  editedAt: editedAt === null ? null : new Date(editedAt),
});

const event = (id: string, createdAt: string): VisitorEvent => ({
  id,
  visitorId: 'v1',
  type: 'moved',
  origin: 'manual',
  fromStageId: 's1',
  toStageId: 's2',
  fromStageName: 'Primeira visita',
  toStageName: 'Contato feito',
  fromPosition: 0,
  toPosition: 1,
  toKind: 'open',
  movementStatus: 'avancou',
  fromStageEnteredAt: new Date('2026-12-01T10:00:00Z'),
  fromResponsibleName: null,
  toResponsibleName: null,
  actorId: 'u1',
  actorName: 'Ana',
  createdAt: new Date(createdAt),
});

describe('mergeHistory', () => {
  it('ordena notas e eventos juntos, do mais recente para o mais antigo', () => {
    const result = mergeHistory(
      [note('n1', '2026-12-02T10:00:00Z'), note('n2', '2026-12-05T10:00:00Z')],
      [event('e1', '2026-12-01T10:00:00Z'), event('e2', '2026-12-03T10:00:00Z')],
    );
    expect(result.map((i) => i.id)).toEqual(['n2', 'e2', 'n1', 'e1']);
    expect(result.map((i) => i.kind)).toEqual(['note', 'event', 'note', 'event']);
  });

  it('usa a data de criação da nota, mesmo depois de editada', () => {
    const result = mergeHistory(
      [note('n1', '2026-12-01T10:00:00Z', '2026-12-10T10:00:00Z')],
      [event('e1', '2026-12-02T10:00:00Z')],
    );
    expect(result.map((i) => i.id)).toEqual(['e1', 'n1']);
  });

  it('desempata datas iguais pelo id em ordem crescente', () => {
    const at = '2026-12-02T10:00:00Z';
    const result = mergeHistory([note('b', at), note('d', at)], [event('c', at), event('a', at)]);
    expect(result.map((i) => i.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('devolve lista vazia sem notas nem eventos', () => {
    expect(mergeHistory([], [])).toEqual([]);
  });
});
