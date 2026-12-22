import type { StageKind } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Dias completos (períodos de 24 h) desde `enteredAt` até `now`, como na v1.
 * Não depende do fuso. Nunca é negativo, e data inválida conta como 0.
 */
export function daysInStage(enteredAt: Date, now: Date): number {
  const elapsed = now.getTime() - enteredAt.getTime();
  if (!Number.isFinite(elapsed) || elapsed <= 0) return 0;
  return Math.floor(elapsed / DAY_MS);
}

/**
 * Atrasado (Req. 10.8, 13.15): etapa do tipo em andamento, com prazo definido,
 * e mais dias completos na etapa do que o prazo.
 */
export function isOverdue(
  stage: { kind: StageKind; expectedDays: number | null },
  enteredAt: Date,
  now: Date,
): boolean {
  if (stage.kind !== 'open' || stage.expectedDays === null) return false;
  return daysInStage(enteredAt, now) > stage.expectedDays;
}
