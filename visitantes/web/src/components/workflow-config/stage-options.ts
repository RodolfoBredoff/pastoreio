// Cores e tipos de etapa no portal, e a conversão do formulário de etapa para o corpo das rotas.
// A validação é a dos esquemas do `shared` (as mesmas mensagens da API).
import { validateOrder } from '@visitantes/shared/movement';
import { collapseSpaces } from '@visitantes/shared/names';
import type { StageKind } from '@visitantes/shared/types';
import {
  COLORS,
  parseInput,
  stageCreateSchema,
  stageUpdateSchema,
  STAGE_KINDS,
  type Color,
  type ParseResult,
  type StageCreateInput,
  type StageUpdateInput,
} from '@visitantes/shared/validation';
import type { StageJson } from './types';

export const COLOR_LABELS: Record<Color, string> = {
  slate: 'Cinza',
  blue: 'Azul',
  green: 'Verde',
  yellow: 'Amarelo',
  orange: 'Laranja',
  red: 'Vermelho',
  purple: 'Roxo',
  pink: 'Rosa',
};

/** Classes escritas por inteiro: o Tailwind só gera as classes que encontra completas no código. */
const SWATCH_CLASSES: Record<Color, string> = {
  slate: 'bg-slate-500',
  blue: 'bg-blue-500',
  green: 'bg-green-500',
  yellow: 'bg-yellow-400',
  orange: 'bg-orange-500',
  red: 'bg-red-500',
  purple: 'bg-purple-500',
  pink: 'bg-pink-500',
};

export function isColor(value: string): value is Color {
  return (COLORS as readonly string[]).includes(value);
}

/** Classe de fundo da amostra da cor; cor desconhecida aparece em cinza. */
export function swatchClass(color: string): string {
  return SWATCH_CLASSES[isColor(color) ? color : 'slate'];
}

export const KIND_LABELS: Record<StageKind, string> = {
  open: 'Em andamento',
  done: 'Concluído (integrado)',
  dropped: 'Encerrado (desistiu)',
};

export const KIND_OPTIONS: ReadonlyArray<{ value: StageKind; label: string }> = STAGE_KINDS.map((value) => ({
  value,
  label: KIND_LABELS[value],
}));

/**
 * Valor do campo "Prazo esperado" para o esquema: vazio vira `null` (sem prazo); senão, o número
 * digitado, com vírgula ou ponto decimal. Não arredonda nem corta: "1,5" vira 1.5 e "abc" vira NaN,
 * e o esquema recusa os dois com a mensagem da API.
 */
export function expectedDaysValue(raw: string): number | null {
  const text = raw.trim();
  if (text === '') return null;
  return Number(text.replace(',', '.'));
}

/** Texto do campo a partir do valor salvo. */
export function expectedDaysText(days: number | null): string {
  return days === null ? '' : String(days);
}

/** "Sem prazo", "1 dia", "3 dias". */
export function describeExpectedDays(days: number | null): string {
  if (days === null) return 'Sem prazo';
  return days === 1 ? '1 dia' : `${days} dias`;
}

/** Valores do formulário de uma etapa, como digitados. */
export type StageDraft = { name: string; color: string; days: string; kind: StageKind };

export type StageField = 'name' | 'color' | 'expected_days' | 'kind';

export const STAGE_FIELDS: readonly StageField[] = ['name', 'color', 'expected_days', 'kind'];

export const EMPTY_STAGE_DRAFT: StageDraft = { name: '', color: 'slate', days: '', kind: 'open' };

export function draftOf(stage: Pick<StageJson, 'name' | 'color' | 'expected_days' | 'kind'>): StageDraft {
  return { name: stage.name, color: stage.color, days: expectedDaysText(stage.expected_days), kind: stage.kind };
}

/** Corpo do `POST /api/workflows/:id/stages`, validado com `stageCreateSchema`. */
export function createStageBody(draft: StageDraft): ParseResult<StageCreateInput> {
  return parseInput(stageCreateSchema, {
    name: draft.name,
    color: draft.color,
    expected_days: expectedDaysValue(draft.days),
    kind: draft.kind,
  });
}

/** Campos do rascunho que diferem da etapa salva (nome comparado sem espaços extras). */
export function stageChanges(stage: StageJson, draft: StageDraft): Partial<Record<StageField, unknown>> {
  const changes: Partial<Record<StageField, unknown>> = {};
  if (collapseSpaces(draft.name) !== stage.name) changes.name = draft.name;
  if (draft.color !== stage.color) changes.color = draft.color;
  const days = expectedDaysValue(draft.days);
  // NaN nunca é igual: entra nas mudanças e o esquema recusa.
  if (days !== stage.expected_days) changes.expected_days = days;
  if (draft.kind !== stage.kind) changes.kind = draft.kind;
  return changes;
}

/**
 * Corpo do `PATCH /api/workflows/:id/stages/:stageId` só com o que mudou, validado com
 * `stageUpdateSchema`. `null` quando nada mudou.
 */
export function updateStageBody(stage: StageJson, draft: StageDraft): ParseResult<StageUpdateInput> | null {
  const changes = stageChanges(stage, draft);
  if (Object.keys(changes).length === 0) return null;
  return parseInput(stageUpdateSchema, changes);
}

/**
 * Nova ordem com o item `index` trocado de lugar com o vizinho (`delta` -1 sobe, +1 desce).
 * Sempre uma permutação exata de `ids` (conferida por `validateOrder`); `null` fora dos limites.
 */
export function moveInOrder(ids: readonly string[], index: number, delta: -1 | 1): string[] | null {
  const target = index + delta;
  const a = ids[index];
  const b = ids[target];
  if (!Number.isInteger(index) || a === undefined || b === undefined) return null;
  const next = [...ids];
  next[index] = b;
  next[target] = a;
  return validateOrder(ids, next);
}

/** Etapas em ordem de posição (cópia). */
export function sortStages(stages: readonly StageJson[]): StageJson[] {
  return [...stages].sort((x, y) => x.position - y.position);
}
