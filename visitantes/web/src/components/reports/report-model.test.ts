import { describe, expect, it } from 'vitest';
import { CHART_COLORS } from './chart-colors';
import {
  filterSummary,
  overdueBoardLink,
  responsibleOptions,
  responsibleRowName,
  stageDurations,
  stageGroups,
  tagFilterOptions,
} from './report-model';
import { DEFAULT_FILTERS } from './report-query';
import { makeReport, TAG_CASAL, TAG_JOVEM, USER_ANA_ID, USERS, WF_MAIN, WF_MAIN_ID, WF_OLD, WF_YOUTH, WF_YOUTH_ID } from './test-fixtures';

describe('stageGroups', () => {
  it('agrupa por workflow na ordem da lista, com a cor de cada etapa', () => {
    const groups = stageGroups(makeReport(), [WF_YOUTH, WF_MAIN, WF_OLD]);
    expect(groups.map((g) => [g.name, g.total])).toEqual([
      ['Jovens', 0],
      ['Integração', 7],
    ]);
    expect(groups[1]?.stages.map((s) => [s.label, s.count, s.fill])).toEqual([
      ['Primeira visita', 4, CHART_COLORS.blue],
      ['Contato feito', 2, CHART_COLORS.green],
      ['Integrado', 1, CHART_COLORS.purple],
    ]);
  });

  it('sem a lista de workflows, usa um nome genérico e cinza', () => {
    const [group] = stageGroups(makeReport({ visitorsByStage: makeReport().visitorsByStage.slice(0, 1) }), []);
    expect(group).toMatchObject({ workflowId: WF_MAIN_ID, name: 'Workflow', archived: false });
    expect(group?.stages[0]?.fill).toBe(CHART_COLORS.slate);
  });
});

describe('stageDurations', () => {
  it('etapa excluída tem nome próprio; com etapas de vários workflows, o nome leva o workflow', () => {
    expect(stageDurations(makeReport(), [WF_MAIN]).map((d) => d.label)).toEqual(['Primeira visita', 'Etapa excluída']);
    const youthStage = WF_YOUTH.stages[0]?.id ?? '';
    const report = makeReport({
      averageDaysByStage: [
        { stageId: WF_MAIN.stages[0]?.id ?? '', name: 'Primeira visita', movements: 1, averageDays: 1 },
        { stageId: youthStage, name: 'Primeira visita', movements: 1, averageDays: 2 },
      ],
    });
    expect(stageDurations(report, [WF_MAIN, WF_YOUTH]).map((d) => d.label)).toEqual([
      'Primeira visita (Integração)',
      'Primeira visita (Jovens)',
    ]);
  });
});

describe('opções e textos dos filtros', () => {
  it('Responsáveis: todos os usuários por nome, com a situação', () => {
    expect(responsibleOptions(USERS)).toEqual([
      { id: USER_ANA_ID, label: 'Ana Souza' },
      { id: USERS[0]?.id, label: 'Bruno Lima (desativado)' },
    ]);
    expect(responsibleRowName({ userId: null, name: null })).toBe('Sem responsável');
    expect(responsibleRowName({ userId: 'x', name: null })).toBe('Usuário removido');
  });

  it('tags: catálogo por nome e as da URL que não existem no fim', () => {
    expect(tagFilterOptions([TAG_JOVEM, TAG_CASAL], ['zz']).map((t) => t.name)).toEqual(['Casal', 'Jovem', 'Tag não encontrada']);
  });

  it('resumo dos filtros para o estado vazio', () => {
    const filters = { ...DEFAULT_FILTERS, workflowId: WF_MAIN_ID, tagIds: [TAG_JOVEM.id] };
    const period = { preset: 'month' as const, from: '2025-12-01', to: '2025-12-31' };
    expect(filterSummary(filters, period, { workflows: [WF_MAIN], tags: [TAG_JOVEM] })).toEqual([
      { label: 'Período', value: 'Dezembro de 2025' },
      { label: 'Workflow', value: 'Integração' },
      { label: 'Tags', value: 'Jovem' },
    ]);
    expect(
      filterSummary(DEFAULT_FILTERS, period, { workflows: [], tags: [], responsibles: [] }).map((i) => i.value),
    ).toEqual(['Dezembro de 2025', 'Todos', 'Todas', 'Todos']);
  });

  it('link dos atrasados no quadro só com um workflow escolhido', () => {
    expect(overdueBoardLink(DEFAULT_FILTERS)).toBeNull();
    expect(overdueBoardLink({ ...DEFAULT_FILTERS, workflowId: WF_YOUTH_ID, tagIds: [TAG_JOVEM.id], responsibleId: USER_ANA_ID })).toBe(
      `/?workflow=${WF_YOUTH_ID}&tag=${TAG_JOVEM.id}&responsavel=${USER_ANA_ID}&atrasados=1`,
    );
  });
});
