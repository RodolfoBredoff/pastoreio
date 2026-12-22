// Regras puras do quadro no portal: escolha do workflow, conversão dos cards para o `filterBoard`
// do shared, movimentação otimista e opções dos filtros.
import type { BoardCard } from '@visitantes/shared/board-filter';
import type { CardJson, StageJson, TagJson, UserOption, WorkflowJson } from './types';

export function isArchived(workflow: { archived_at: string | null }): boolean {
  return workflow.archived_at !== null;
}

/**
 * Workflow aberto no quadro: o da URL, se existir; senão o primeiro ativo; senão o primeiro
 * arquivado. A API já manda os ativos antes dos arquivados, cada grupo por nome.
 */
export function pickWorkflow(workflows: readonly WorkflowJson[], requestedId: string | null): WorkflowJson | null {
  const requested = requestedId === null ? undefined : workflows.find((w) => w.id === requestedId);
  return requested ?? workflows.find((w) => !isArchived(w)) ?? workflows[0] ?? null;
}

/** Card no formato do `filterBoard`, com o card original junto. */
export type BoardItem = BoardCard & { card: CardJson };

export function toBoardItems(stages: readonly StageJson[], cards: readonly CardJson[]): BoardItem[] {
  const byId = new Map(stages.map((s) => [s.id, s]));
  return cards.map((card) => {
    const stage = byId.get(card.stage_id);
    return {
      id: card.id,
      fullName: card.full_name,
      responsibleId: card.responsible_id,
      tagIds: card.tags.map((t) => t.id),
      stageEnteredAt: new Date(card.stage_entered_at),
      stage: { kind: stage?.kind ?? 'open', expectedDays: stage?.expected_days ?? null },
      card,
    };
  });
}

/** Só os campos do card, a partir do `VisitorJson` (que tem também o cadastro). */
export function cardFromVisitor(visitor: CardJson): CardJson {
  return {
    id: visitor.id,
    stage_id: visitor.stage_id,
    full_name: visitor.full_name,
    phone: visitor.phone,
    responsible_id: visitor.responsible_id,
    responsible_name: visitor.responsible_name,
    tags: visitor.tags.map((t) => ({ id: t.id, name: t.name, color: t.color })),
    stage_entered_at: visitor.stage_entered_at,
    days_in_stage: visitor.days_in_stage,
    overdue: visitor.overdue,
  };
}

/**
 * Movimentação otimista: o card vai para a etapa nova com a entrada "agora" e passa para o fim da
 * lista, onde a API também o põe (o quadro vem em ordem de entrada na etapa).
 */
export function moveCard(cards: readonly CardJson[], visitorId: string, toStageId: string, now: Date): CardJson[] {
  const card = cards.find((c) => c.id === visitorId);
  if (card === undefined) return [...cards];
  const moved: CardJson = { ...card, stage_id: toStageId, stage_entered_at: now.toISOString(), days_in_stage: 0, overdue: false };
  return [...cards.filter((c) => c.id !== visitorId), moved];
}

/** Volta o card ao estado anterior, na posição em que estava. */
export function restoreCard(cards: readonly CardJson[], previous: CardJson, index: number): CardJson[] {
  const rest = cards.filter((c) => c.id !== previous.id);
  const at = Math.max(0, Math.min(index, rest.length));
  return [...rest.slice(0, at), previous, ...rest.slice(at)];
}

/** Troca o card pela versão da API, no mesmo lugar. Card que não está no quadro fica de fora. */
export function replaceCard(cards: readonly CardJson[], card: CardJson): CardJson[] {
  return cards.map((c) => (c.id === card.id ? card : c));
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'pt-BR');

/** Tags do filtro: o catálogo e, se ele não carregar, as tags que aparecem nos cards. */
export function tagOptions(catalog: readonly TagJson[] | undefined, cards: readonly CardJson[]): TagJson[] {
  const options = new Map<string, TagJson>();
  for (const tag of catalog ?? []) options.set(tag.id, tag);
  for (const card of cards) for (const tag of card.tags) if (!options.has(tag.id)) options.set(tag.id, tag);
  return [...options.values()].sort(byName);
}

/**
 * Responsáveis do filtro (só Gestor): os usuários que podem ser Responsável e quem já é Responsável
 * de algum card (por exemplo, um usuário desativado depois da atribuição).
 */
export function responsibleOptions(users: readonly UserOption[] | undefined, cards: readonly CardJson[]): UserOption[] {
  const options = new Map<string, UserOption>();
  for (const user of users ?? []) options.set(user.id, user);
  for (const card of cards) {
    if (card.responsible_id !== null && !options.has(card.responsible_id)) {
      options.set(card.responsible_id, { id: card.responsible_id, name: card.responsible_name ?? 'Usuário sem nome' });
    }
  }
  return [...options.values()].sort(byName);
}
