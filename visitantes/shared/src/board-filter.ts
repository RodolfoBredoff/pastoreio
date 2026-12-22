import { isOverdue } from './overdue';
import type { StageKind } from './types';

/** Dados mínimos de um card do quadro usados pelos filtros. */
export type BoardCard = {
  id: string;
  fullName: string;
  responsibleId: string | null;
  tagIds: readonly string[];
  stageEnteredAt: Date;
  stage: { kind: StageKind; expectedDays: number | null };
};

/**
 * Filtros do quadro (Req. 10.9). Filtro ausente ou vazio fica inativo, e os
 * ativos se combinam com "e".
 */
export type BoardFilter = {
  /** Trecho do nome. Ignora maiúsculas, acentos e espaços nas bordas ou repetidos. */
  name?: string;
  /** O card precisa ter pelo menos uma destas tags. Lista vazia não filtra. */
  tagIds?: readonly string[];
  /** `undefined` não filtra; `null` mostra só os sem Responsável; um id mostra só os dele. */
  responsibleId?: string | null;
  /** `true` mostra só os Atrasados. */
  onlyOverdue?: boolean;
};

/** Chave de busca: minúsculas pt-BR, sem acentos, espaços colapsados e sem bordas. */
function searchKey(text: string): string {
  return text
    .toLocaleLowerCase('pt-BR')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Devolve, na ordem original, os cards que atendem a todos os filtros ativos. */
export function filterBoard<C extends BoardCard>(cards: readonly C[], f: BoardFilter, now: Date): C[] {
  const term = searchKey(f.name ?? '');
  const tags = f.tagIds && f.tagIds.length > 0 ? new Set(f.tagIds) : null;
  const byResponsible = f.responsibleId !== undefined;
  const onlyOverdue = f.onlyOverdue === true;

  return cards.filter((card) => {
    if (term !== '' && !searchKey(card.fullName).includes(term)) return false;
    if (tags && !card.tagIds.some((id) => tags.has(id))) return false;
    if (byResponsible && card.responsibleId !== f.responsibleId) return false;
    if (onlyOverdue && !isOverdue(card.stage, card.stageEnteredAt, now)) return false;
    return true;
  });
}
