import type { MovementStatus, StageKind } from './types';

/**
 * Status de uma Movimentação (Req. 10.5).
 *
 * O tipo da etapa de destino tem precedência: destino concluído → 'concluiu',
 * destino encerrado → 'encerrou'. Nos demais casos decide a posição:
 * maior que a de origem → 'avancou', menor → 'retrocedeu'.
 *
 * Mover para a mesma etapa não gera Movimentação (Req. 10.7) e é barrado antes
 * desta função. Se as posições vierem iguais mesmo assim, o resultado é
 * 'retrocedeu', porque o destino não está à frente da origem.
 */
export function movementStatus(
  from: { position: number },
  to: { position: number; kind: StageKind },
): MovementStatus {
  if (to.kind === 'done') return 'concluiu';
  if (to.kind === 'dropped') return 'encerrou';
  return to.position > from.position ? 'avancou' : 'retrocedeu';
}

/**
 * Valida uma nova ordem de etapas (Req. 5.8).
 *
 * Aceita só se `proposed` for um array de strings com cada id de `currentIds`
 * exatamente uma vez, sem ids a mais. Devolve uma cópia da ordem aceita, em
 * que o índice de cada id é a nova posição (0..n-1). Caso contrário, `null`.
 */
export function validateOrder(currentIds: readonly string[], proposed: unknown): string[] | null {
  if (!Array.isArray(proposed)) return null;
  const current = new Set(currentIds);
  if (current.size !== currentIds.length) return null;
  if (proposed.length !== current.size) return null;

  const seen = new Set<string>();
  // for...of também visita os buracos de arrays esparsos (como undefined).
  for (const id of proposed as unknown[]) {
    if (typeof id !== 'string' || !current.has(id) || seen.has(id)) return null;
    seen.add(id);
  }
  return [...seen];
}
