// Regras puras do quadro no portal.
import { describe, expect, it } from 'vitest';
import { cardFromVisitor, moveCard, pickWorkflow, replaceCard, responsibleOptions, restoreCard, tagOptions } from './board-model';
import { ANA, BRUNO, CARLA, TAG_CASAL, TAG_JOVEM, WF_ARCHIVED, WF_MAIN, WF_NO_STAGES } from './test-fixtures';

const ids = (cards: { id: string }[]) => cards.map((c) => c.id);

describe('pickWorkflow', () => {
  it('usa o da URL quando existe, senão o primeiro ativo, senão o primeiro arquivado', () => {
    const list = [WF_MAIN, WF_NO_STAGES, WF_ARCHIVED];
    expect(pickWorkflow(list, 'wf-old')?.id).toBe('wf-old');
    expect(pickWorkflow(list, 'nao-existe')?.id).toBe('wf-1');
    expect(pickWorkflow(list, null)?.id).toBe('wf-1');
    expect(pickWorkflow([WF_ARCHIVED], null)?.id).toBe('wf-old');
    expect(pickWorkflow([], 'wf-1')).toBeNull();
  });
});

describe('movimentação otimista', () => {
  const now = new Date('2026-12-10T15:00:00.000Z');

  it('moveCard põe o card na etapa nova, no fim, com entrada agora e sem atraso', () => {
    const next = moveCard([ANA, BRUNO, CARLA], 'v-ana', 's2', now);
    expect(ids(next)).toEqual(['v-bruno', 'v-carla', 'v-ana']);
    expect(next[2]).toEqual({ ...ANA, stage_id: 's2', stage_entered_at: now.toISOString(), days_in_stage: 0, overdue: false });
  });

  it('restoreCard devolve o card como era e na posição antiga', () => {
    const moved = moveCard([ANA, BRUNO, CARLA], 'v-ana', 's2', now);
    expect(restoreCard(moved, ANA, 0)).toEqual([ANA, BRUNO, CARLA]);
    expect(ids(restoreCard([BRUNO], ANA, 5))).toEqual(['v-bruno', 'v-ana']);
  });

  it('replaceCard troca no lugar e ignora card que não está no quadro', () => {
    const updated = { ...BRUNO, full_name: 'Bruno L.' };
    expect(replaceCard([ANA, BRUNO], updated)).toEqual([ANA, updated]);
    expect(replaceCard([ANA], updated)).toEqual([ANA]);
  });

  it('cardFromVisitor deixa só os campos do card', () => {
    const visitor = { ...ANA, email: 'ana@exemplo.org', address: 'Rua A' };
    expect(cardFromVisitor(visitor)).toEqual(ANA);
  });
});

describe('opções dos filtros', () => {
  it('tags: catálogo mais as tags dos cards, por nome, sem repetir', () => {
    expect(tagOptions([TAG_JOVEM], [ANA, CARLA])).toEqual([TAG_CASAL, TAG_JOVEM]);
    expect(tagOptions(undefined, [])).toEqual([]);
  });

  it('responsáveis: os atribuíveis mais quem já é Responsável de algum card', () => {
    expect(responsibleOptions([{ id: 'u-gestor', name: 'Maria Gestora' }], [ANA, BRUNO, CARLA])).toEqual([
      { id: 'u-acolhedor', name: 'João Acolhedor' },
      { id: 'u-gestor', name: 'Maria Gestora' },
    ]);
  });
});
