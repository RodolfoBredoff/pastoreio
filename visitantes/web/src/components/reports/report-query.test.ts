import { REPORT_MESSAGES } from '@visitantes/shared/validation';
import { describe, expect, it } from 'vitest';
import {
  changePreset,
  DEFAULT_FILTERS,
  hasActiveFilters,
  readFilters,
  reportRequest,
  shiftPeriod,
  writeFilters,
  type ReportFilters,
} from './report-query';

const WF = '11111111-1111-4111-8111-111111111111';
const TAG_A = '22222222-2222-4222-8222-222222222222';
const TAG_B = '33333333-3333-4333-8333-333333333333';
const USER = '44444444-4444-4444-8444-444444444444';
const TODAY = '2025-12-31';

const params = (qs: string) => new URLSearchParams(qs);

describe('readFilters e writeFilters', () => {
  it('lê os filtros da URL e escreve de volta sem perder outros parâmetros', () => {
    const qs = `workflow_id=${WF}&tag_ids=${TAG_A}&tag_ids=${TAG_B}&responsible_id=${USER}&preset=week&ref=2025-12-01&outro=1`;
    const filters = readFilters(params(qs), true);
    expect(filters).toEqual({
      workflowId: WF,
      tagIds: [TAG_A, TAG_B],
      responsibleId: USER,
      preset: 'week',
      ref: '2025-12-01',
      from: null,
      to: null,
    });
    expect(writeFilters(params('outro=1'), filters).toString()).toBe(
      `outro=1&workflow_id=${WF}&tag_ids=${TAG_A}&tag_ids=${TAG_B}&responsible_id=${USER}&preset=week&ref=2025-12-01`,
    );
  });

  it('Acolhedor: responsible_id da URL é ignorado', () => {
    expect(readFilters(params(`responsible_id=${USER}`), false).responsibleId).toBeNull();
  });

  it('padrão (mês atual) não escreve nada; ref só fora do personalizado; datas só nele', () => {
    expect(writeFilters(params(''), DEFAULT_FILTERS).toString()).toBe('');
    expect(hasActiveFilters(DEFAULT_FILTERS)).toBe(false);
    const custom: ReportFilters = { ...DEFAULT_FILTERS, preset: 'custom', ref: '2025-01-01', from: '2025-12-01', to: '2025-12-10' };
    expect(writeFilters(params(''), custom).toString()).toBe('preset=custom&from=2025-12-01&to=2025-12-10');
    expect(writeFilters(params(''), { ...DEFAULT_FILTERS, ref: '2025-11-01', from: '2025-01-01' }).toString()).toBe('ref=2025-11-01');
  });
});

describe('reportRequest', () => {
  it('padrão: mês com ref = hoje em São Paulo', () => {
    expect(reportRequest(params(''), { allowResponsible: true, today: TODAY })).toEqual({
      ok: true,
      query: { preset: 'month', ref: TODAY },
      period: { preset: 'month', from: '2025-12-01', to: '2025-12-31' },
    });
  });

  it('personalizado manda from e to, sem ref', () => {
    const result = reportRequest(params('preset=custom&from=2025-12-01&to=2025-12-10&ref=2025-01-01'), {
      allowResponsible: true,
      today: TODAY,
    });
    expect(result).toMatchObject({ ok: true, query: { preset: 'custom', from: '2025-12-01', to: '2025-12-10' } });
    expect(result.ok && 'ref' in result.query).toBe(false);
  });

  it('Acolhedor nunca manda responsible_id', () => {
    const result = reportRequest(params(`responsible_id=${USER}&tag_ids=${TAG_A}`), { allowResponsible: false, today: TODAY });
    expect(result).toEqual({
      ok: true,
      query: { preset: 'month', ref: TODAY, tag_ids: [TAG_A] },
      period: { preset: 'month', from: '2025-12-01', to: '2025-12-31' },
    });
  });

  it('erros do esquema da API viram mensagem com o filtro', () => {
    const opts = { allowResponsible: true, today: TODAY };
    expect(reportRequest(params('preset=custom&from=2025-12-10&to=2025-12-01'), opts)).toEqual({
      ok: false,
      error: { message: REPORT_MESSAGES.order, field: 'from' },
    });
    expect(reportRequest(params('preset=custom&from=2025-12-10'), opts)).toEqual({
      ok: false,
      error: { message: REPORT_MESSAGES.toRequired, field: 'to' },
    });
    expect(reportRequest(params('workflow_id=abc'), opts)).toEqual({
      ok: false,
      error: { message: REPORT_MESSAGES.workflow, field: 'workflow' },
    });
    expect(reportRequest(params('tag_ids=x'), opts)).toMatchObject({ ok: false, error: { field: 'tags' } });
    expect(reportRequest(params('ref=2025-02-30'), opts)).toMatchObject({ ok: false, error: { field: 'period' } });
  });
});

describe('navegação de período', () => {
  it('anterior e próximo guardam o primeiro dia; o período atual tira ref', () => {
    const month = { ...DEFAULT_FILTERS };
    const current = { preset: 'month' as const, from: '2025-12-01', to: '2025-12-31' };
    const previous = shiftPeriod(month, current, -1, TODAY);
    expect(previous?.ref).toBe('2025-11-01');
    const back = shiftPeriod({ ...month, ref: '2025-11-01' }, { preset: 'month', from: '2025-11-01', to: '2025-11-30' }, 1, TODAY);
    expect(back?.ref).toBeNull();
    const week = { ...DEFAULT_FILTERS, preset: 'week' as const };
    expect(shiftPeriod(week, { preset: 'week', from: '2025-12-29', to: '2026-01-04' }, -1, TODAY)?.ref).toBe('2025-12-22');
    // Depois de 2100 a API não aceita datas: sem "próximo".
    expect(shiftPeriod(week, { preset: 'week', from: '2100-12-27', to: '2101-01-02' }, 1, TODAY)).toBeNull();
  });

  it('personalizado começa com as datas do período da tela; sair dele volta ao atual', () => {
    const current = { preset: 'month' as const, from: '2025-11-01', to: '2025-11-30' };
    const custom = changePreset({ ...DEFAULT_FILTERS, ref: '2025-11-01' }, 'custom', current);
    expect(custom).toMatchObject({ preset: 'custom', ref: null, from: '2025-11-01', to: '2025-11-30' });
    expect(changePreset(custom, 'week', null)).toMatchObject({ preset: 'week', ref: null, from: null, to: null });
    expect(changePreset({ ...DEFAULT_FILTERS, ref: '2025-11-01' }, 'year', current)).toMatchObject({ preset: 'year', ref: '2025-11-01' });
  });
});
