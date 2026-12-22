import type { Note, VisitorEvent } from './types';

/** Item do histórico do Visitante: uma Anotação ou um Evento_de_Histórico. */
export type HistoryItem =
  | { kind: 'note'; id: string; at: Date; note: Note }
  | { kind: 'event'; id: string; at: Date; event: VisitorEvent };

/** Data inválida vai para o fim, para a ordem continuar total. */
function timeOf(d: Date): number {
  const t = d.getTime();
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

function compareItems(a: HistoryItem, b: HistoryItem): number {
  const ta = timeOf(a.at);
  const tb = timeOf(b.at);
  if (ta !== tb) return ta > tb ? -1 : 1;
  // Desempate por id (comparação de código, independente de locale).
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  // Ids iguais entre tabelas diferentes: nota antes de evento.
  if (a.kind !== b.kind) return a.kind === 'note' ? -1 : 1;
  return 0;
}

/**
 * Junta notas e eventos em ordem decrescente de data (Req. 11.6). A data da
 * nota é a de criação, que não muda quando ela é editada. Empates de data são
 * decididos pelo id em ordem crescente.
 */
export function mergeHistory(notes: readonly Note[], events: readonly VisitorEvent[]): HistoryItem[] {
  const items: HistoryItem[] = [
    ...notes.map((note): HistoryItem => ({ kind: 'note', id: note.id, at: note.createdAt, note })),
    ...events.map((event): HistoryItem => ({ kind: 'event', id: event.id, at: event.createdAt, event })),
  ];
  return items.sort(compareItems);
}
