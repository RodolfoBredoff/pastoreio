// Filtros do relatório (`reportQueryInput` e `reportQuerySchema`; Req. 13.4, 13.5, 16.2).
import { describe, expect, it } from 'vitest';
import {
  parseInput,
  reportQueryInput,
  reportQuerySchema,
  REPORT_MAX_TAGS,
  REPORT_MESSAGES,
  type QueryParams,
} from './validation';

const WF = '11111111-1111-4111-8111-111111111111';
const TAG_A = '22222222-2222-4222-8222-222222222222';
const TAG_B = '33333333-3333-4333-8333-333333333333';
const USER = '44444444-4444-4444-8444-444444444444';

/**
 * `getAll` de uma query string, como o `URLSearchParams` (que não está nos tipos do `shared`, sem
 * DOM nem Node). Não troca `+` por espaço; os testes não usam.
 */
function searchParams(qs: string): QueryParams {
  const pairs = qs
    .split('&')
    .filter((part) => part !== '')
    .map((part) => {
      const eq = part.indexOf('=');
      return eq < 0
        ? [decodeURIComponent(part), '']
        : [decodeURIComponent(part.slice(0, eq)), decodeURIComponent(part.slice(eq + 1))];
    });
  return { getAll: (name) => pairs.filter(([key]) => key === name).map(([, value]) => value ?? '') };
}

const parseQuery = (qs: string) => parseInput(reportQuerySchema, reportQueryInput(searchParams(qs)));

describe('reportQueryInput', () => {
  it('tag_ids aceita a chave repetida e valores separados por vírgula; vazios contam como ausentes', () => {
    expect(reportQueryInput(searchParams(`tag_ids=${TAG_A}&tag_ids=${TAG_B},&workflow_id=&preset=week`))).toEqual({
      tag_ids: [TAG_A, TAG_B],
      preset: 'week',
    });
    expect(reportQueryInput(searchParams(`tag_ids=${TAG_A},${TAG_B}&outra=1`))).toEqual({ tag_ids: [TAG_A, TAG_B] });
  });

  it('outro parâmetro repetido vira lista, que o esquema recusa com o campo', () => {
    expect(reportQueryInput(searchParams(`workflow_id=${WF}&workflow_id=${WF}`))).toEqual({
      workflow_id: [WF, WF],
    });
    expect(parseQuery(`workflow_id=${WF}&workflow_id=${WF}`)).toEqual({
      ok: false,
      message: REPORT_MESSAGES.workflow,
      field: 'workflow_id',
    });
  });
});

describe('reportQuerySchema', () => {
  it('sem parâmetros: mês da data de referência que a API completa', () => {
    expect(parseQuery('')).toEqual({ ok: true, data: { preset: 'month' } });
  });

  it('aceita todos os filtros, com ids em minúsculas e tags sem repetição', () => {
    const qs = `workflow_id=${WF.toUpperCase()}&tag_ids=${TAG_A}&tag_ids=${TAG_A.toUpperCase()}&responsible_id=${USER}&preset=custom&from=2026-01-01&to=2026-03-31&ref=2026-02-10`;
    expect(parseQuery(qs)).toEqual({
      ok: true,
      data: {
        workflow_id: WF,
        tag_ids: [TAG_A],
        responsible_id: USER,
        preset: 'custom',
        ref: '2026-02-10',
        from: '2026-01-01',
        to: '2026-03-31',
      },
    });
    expect(parseQuery('preset=year&ref=2024-02-29')).toEqual({ ok: true, data: { preset: 'year', ref: '2024-02-29' } });
  });

  it.each([
    ['preset=dia', REPORT_MESSAGES.preset, 'preset'],
    ['preset=week&ref=2026-02-30', REPORT_MESSAGES.ref, 'ref'],
    ['preset=month&ref=1899-12-31', REPORT_MESSAGES.ref, 'ref'],
    ['preset=custom&to=2026-01-31', REPORT_MESSAGES.fromRequired, 'from'],
    ['preset=custom&from=2026-01-01', REPORT_MESSAGES.toRequired, 'to'],
    ['preset=custom&from=2026-02-01&to=2026-01-31', REPORT_MESSAGES.order, 'from'],
    ['preset=custom&from=01/01/2026&to=2026-01-31', REPORT_MESSAGES.from, 'from'],
    ['preset=custom&from=2026-01-01&to=2101-01-01', REPORT_MESSAGES.to, 'to'],
    ['preset=month&from=2026-01-01', REPORT_MESSAGES.datesOnlyCustom, 'from'],
    ['to=2026-01-31', REPORT_MESSAGES.datesOnlyCustom, 'to'],
    ['workflow_id=abc', REPORT_MESSAGES.workflow, 'workflow_id'],
    [`tag_ids=${TAG_A},xyz`, REPORT_MESSAGES.tag, 'tag_ids.1'],
    ['responsible_id=1', REPORT_MESSAGES.responsible, 'responsible_id'],
  ])('%s → 422 "%s" (%s)', (qs, message, field) => {
    expect(parseQuery(qs)).toEqual({ ok: false, message, field });
  });

  it(`aceita até ${REPORT_MAX_TAGS} tags`, () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(parseInput(reportQuerySchema, { tag_ids: ids(REPORT_MAX_TAGS) }).ok).toBe(true);
    expect(parseInput(reportQuerySchema, { tag_ids: ids(REPORT_MAX_TAGS + 1) })).toEqual({
      ok: false,
      message: REPORT_MESSAGES.tooManyTags,
      field: 'tag_ids',
    });
  });
});
