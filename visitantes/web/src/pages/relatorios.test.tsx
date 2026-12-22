// Página /relatorios (Req. 13.1, 13.4, 13.5, 13.7–13.17): parâmetros da consulta, filtros na URL,
// cancelamento do pedido anterior, validação do período personalizado, perfil do Acolhedor, cartões,
// tabelas alternativas dos gráficos, estado vazio e erro 422 da API.
import type { Report } from '@visitantes/shared/reports/compute';
import { resolvePeriod, type PeriodPreset } from '@visitantes/shared/reports/periods';
import { REPORT_MESSAGES } from '@visitantes/shared/validation';
import { configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  emptyReport,
  makeReport,
  TAG_CASAL,
  TAG_JOVEM,
  USER_ANA_ID,
  USERS,
  WF_MAIN,
  WF_MAIN_ID,
  WF_OLD,
  WF_YOUTH,
} from '../components/reports/test-fixtures';
import { ACOLHEDOR_ME, GESTOR_ME, json, type Call, type Reply } from '../test/fetch';
import { currentLocation, renderApp } from '../test/render-app';

// Com a suíte inteira rodando em paralelo, a primeira carga da página (lazy) passa de 1 s.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

beforeAll(async () => {
  await import('./relatorios');
});

// 01/01/2026 01:30 em UTC ainda é 31/12/2025 22:30 em São Paulo: o padrão é dezembro de 2025.
const TODAY_SP = '2025-12-31';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T01:30:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Routes = Parameters<typeof renderApp>[1];
type Handler = Routes[string];

function queryOf(call: Call): URLSearchParams {
  return new URLSearchParams(call.url.split('?')[1] ?? '');
}

/**
 * Relatório como a API responderia à consulta: com o Período dela e, com `workflow_id`, só as
 * etapas desse workflow.
 */
function reportFor(call: Call, overrides: Partial<Report> = {}): Reply {
  const q = queryOf(call);
  const period = resolvePeriod(
    (q.get('preset') ?? 'month') as PeriodPreset,
    q.get('ref') ?? TODAY_SP,
    q.get('from') ?? undefined,
    q.get('to') ?? undefined,
  );
  const base = makeReport({ period });
  const workflowId = q.get('workflow_id');
  const visitorsByStage =
    workflowId === null ? base.visitorsByStage : base.visitorsByStage.filter((s) => s.workflowId === workflowId);
  return json(200, { ...base, visitorsByStage, ...overrides });
}

function routes(me: unknown, reports: Handler = (call) => reportFor(call)): Routes {
  return {
    'GET /api/me': json(200, me),
    'GET /api/workflows': json(200, { workflows: [WF_MAIN, WF_YOUTH, WF_OLD] }),
    'GET /api/tags': json(200, { tags: [TAG_JOVEM, TAG_CASAL] }),
    'GET /api/users': json(200, { users: USERS }),
    'GET /api/reports': reports,
  };
}

const reportCalls = (calls: Call[]) => calls.filter((c) => c.path === '/api/reports');

/** Parâmetros do último `GET /api/reports`; `tag_ids` como lista. */
function lastQuery(calls: Call[]): Record<string, string | string[]> {
  const call = reportCalls(calls).at(-1);
  if (call === undefined) throw new Error('nenhum GET /api/reports');
  const q = queryOf(call);
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(q.keys())) out[key] = key === 'tag_ids' ? q.getAll(key) : (q.get(key) ?? '');
  return out;
}

/** Espera a consulta com estes parâmetros (o último pedido). */
async function expectQuery(calls: Call[], expected: Record<string, string | string[]>) {
  await waitFor(() => expect(lastQuery(calls)).toEqual(expected));
}

async function openReports(path: string, r: Routes) {
  const fetch = renderApp(path, r);
  await screen.findByRole('heading', { name: 'Visão geral' });
  return fetch;
}

/** Cartão de um indicador, pelo nome. */
function card(label: string): HTMLElement {
  const term = screen.getByText(label, { selector: 'dt' });
  const root = term.closest<HTMLElement>('[data-stat]');
  if (root === null) throw new Error(`cartão ${label} não encontrado`);
  return root;
}

/** Linhas de uma tabela (cabeçalho de linha e células) como texto. */
function rowsOf(table: HTMLElement): string[][] {
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => Array.from(row.querySelectorAll('th, td'), (cell) => cell.textContent ?? ''));
}

describe('relatórios: consulta e filtros na URL', () => {
  it('padrão: mês atual com a data de hoje em São Paulo', async () => {
    const { calls } = await openReports('/relatorios', routes(GESTOR_ME));
    expect(lastQuery(calls)).toEqual({ preset: 'month', ref: TODAY_SP });
    expect(currentLocation()).toBe('/relatorios');
    expect(screen.getByText('Dezembro de 2025')).toBeInTheDocument();
    expect(screen.getByText('Dados de 01/12/2025 a 31/12/2025.')).toBeInTheDocument();
  });

  it('workflow: arquivados em grupo próprio; escolher um vai para a URL e para a consulta', async () => {
    const user = userEvent.setup();
    const { calls } = await openReports('/relatorios', routes(GESTOR_ME));
    const select = screen.getByRole('combobox', { name: 'Workflow' });
    expect(within(select).getByRole('group', { name: 'Arquivados' })).toHaveTextContent('Campanha 2024 (arquivado)');
    await user.selectOptions(select, 'Integração');
    expect(currentLocation()).toBe(`/relatorios?workflow_id=${WF_MAIN_ID}`);
    await expectQuery(calls, { preset: 'month', workflow_id: WF_MAIN_ID, ref: TODAY_SP });
  });

  it('tags: várias escolhidas repetem a chave na URL e na consulta', async () => {
    const user = userEvent.setup();
    const { calls } = await openReports('/relatorios', routes(GESTOR_ME));
    await user.click(screen.getByRole('button', { name: 'Tags' }));
    await user.click(screen.getByRole('checkbox', { name: 'Jovem' }));
    await user.click(screen.getByRole('checkbox', { name: 'Casal' }));
    expect(currentLocation()).toBe(`/relatorios?tag_ids=${TAG_JOVEM.id}&tag_ids=${TAG_CASAL.id}`);
    await expectQuery(calls, { preset: 'month', tag_ids: [TAG_JOVEM.id, TAG_CASAL.id], ref: TODAY_SP });
  });

  it('período: semana atual, anterior e de volta à atual', async () => {
    const user = userEvent.setup();
    const { calls } = await openReports('/relatorios', routes(GESTOR_ME));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Período' }), 'Semana');
    expect(currentLocation()).toBe('/relatorios?preset=week');
    await expectQuery(calls, { preset: 'week', ref: TODAY_SP });
    expect(screen.getByText('Semana de 29/12/2025 a 04/01/2026')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Esta semana' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Semana anterior' }));
    expect(currentLocation()).toBe('/relatorios?preset=week&ref=2025-12-22');
    await expectQuery(calls, { preset: 'week', ref: '2025-12-22' });

    await user.click(screen.getByRole('button', { name: 'Esta semana' }));
    expect(currentLocation()).toBe('/relatorios?preset=week');
    await expectQuery(calls, { preset: 'week', ref: TODAY_SP });
  });

  it('Responsável (Gestor): todos os usuários, inclusive desativados', async () => {
    const user = userEvent.setup();
    const { calls } = await openReports('/relatorios', routes(GESTOR_ME));
    const select = screen.getByRole('combobox', { name: 'Responsável' });
    await waitFor(() => expect(within(select).getByRole('option', { name: 'Bruno Lima (desativado)' })).toBeInTheDocument());
    await user.selectOptions(select, 'Ana Souza');
    expect(currentLocation()).toBe(`/relatorios?responsible_id=${USER_ANA_ID}`);
    await expectQuery(calls, { preset: 'month', responsible_id: USER_ANA_ID, ref: TODAY_SP });
  });

  it('trocar um filtro cancela o pedido anterior', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp(
      '/relatorios',
      routes(GESTOR_ME, (call) => (queryOf(call).get('preset') === 'year' ? reportFor(call) : new Promise<Reply>(() => {}))),
    );
    await waitFor(() => expect(reportCalls(calls).length).toBeGreaterThan(0));
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Período' }), 'Ano');
    await screen.findByRole('heading', { name: 'Visão geral' });
    const all = reportCalls(calls);
    expect(lastQuery(calls)).toEqual({ preset: 'year', ref: TODAY_SP });
    expect(all.slice(0, -1).every((c) => c.init.signal?.aborted === true)).toBe(true);
    expect(all.at(-1)?.init.signal?.aborted).toBe(false);
  });

  it('personalizado: começa com o período da tela e valida as datas antes de consultar', async () => {
    const user = userEvent.setup();
    const { calls } = await openReports('/relatorios', routes(GESTOR_ME));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Período' }), 'Personalizado');
    expect(currentLocation()).toBe('/relatorios?preset=custom&from=2025-12-01&to=2025-12-31');
    await expectQuery(calls, { preset: 'custom', from: '2025-12-01', to: '2025-12-31' });
    const before = reportCalls(calls).length;

    const from = screen.getByLabelText('De');
    const to = screen.getByLabelText('Até');
    fireEvent.change(from, { target: { value: '2026-01-10' } });
    await user.click(screen.getByRole('button', { name: 'Aplicar' }));
    expect(screen.getByRole('alert')).toHaveTextContent(REPORT_MESSAGES.order);
    expect(from).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(from, { target: { value: '2025-11-15' } });
    fireEvent.change(to, { target: { value: '' } });
    await user.click(screen.getByRole('button', { name: 'Aplicar' }));
    expect(screen.getByRole('alert')).toHaveTextContent(REPORT_MESSAGES.toRequired);
    expect(currentLocation()).toBe('/relatorios?preset=custom&from=2025-12-01&to=2025-12-31');
    expect(reportCalls(calls)).toHaveLength(before);

    fireEvent.change(to, { target: { value: '2025-12-10' } });
    await user.click(screen.getByRole('button', { name: 'Aplicar' }));
    expect(currentLocation()).toBe('/relatorios?preset=custom&from=2025-11-15&to=2025-12-10');
    await expectQuery(calls, { preset: 'custom', from: '2025-11-15', to: '2025-12-10' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('filtro inválido na URL mostra a mensagem e não consulta', async () => {
    const { calls } = renderApp('/relatorios?preset=custom&from=2025-12-10&to=2025-12-01', routes(GESTOR_ME));
    expect(await screen.findByRole('alert')).toHaveTextContent(REPORT_MESSAGES.order);
    expect(reportCalls(calls)).toHaveLength(0);
  });

  it('422 da API: mostra a mensagem e marca o filtro do campo', async () => {
    const unknownWorkflow = '0a000000-0000-4000-8000-0000000000ff';
    renderApp(
      `/relatorios?workflow_id=${unknownWorkflow}`,
      routes(GESTOR_ME, json(422, { error: 'Workflow inválido', field: 'workflow_id' })),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Workflow inválido');
    const select = screen.getByRole('combobox', { name: 'Workflow' });
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(select).toHaveAccessibleDescription('Workflow inválido');
    expect(within(select).getByRole('option', { name: 'Workflow não encontrado' })).toBeInTheDocument();
  });
});

describe('relatórios: perfil do Acolhedor', () => {
  it('sem filtro nem tabela de Responsável, e nunca manda responsible_id', async () => {
    const user = userEvent.setup();
    const { calls } = await openReports(
      `/relatorios?responsible_id=${USER_ANA_ID}`,
      routes(ACOLHEDOR_ME, (call) => reportFor(call, { byResponsible: null })),
    );
    expect(screen.queryByRole('combobox', { name: 'Responsável' })).toBeNull();
    expect(screen.queryByRole('table', { name: 'Por responsável' })).toBeNull();
    expect(lastQuery(calls)).toEqual({ preset: 'month', ref: TODAY_SP });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Workflow' }), 'Jovens');
    await expectQuery(calls, { preset: 'month', workflow_id: WF_YOUTH.id, ref: TODAY_SP });
    expect(currentLocation()).toBe(`/relatorios?workflow_id=${WF_YOUTH.id}`);
    expect(reportCalls(calls).every((c) => !queryOf(c).has('responsible_id'))).toBe(true);
    expect(calls.some((c) => c.path === '/api/users')).toBe(false);
  });
});

describe('relatórios: indicadores', () => {
  it('cartões com contagens, taxas com 1 casa e mediana com 1 casa', async () => {
    await openReports('/relatorios', routes(GESTOR_ME));
    expect(within(card('Participantes')).getByText('12')).toBeInTheDocument();
    expect(within(card('Novos visitantes')).getByText('7')).toBeInTheDocument();
    expect(card('Taxa de retorno')).toHaveTextContent('42,9%');
    expect(card('Taxa de retorno')).toHaveTextContent('3 de 7 novos visitantes');
    expect(card('Taxa de integração')).toHaveTextContent('14,3%');
    expect(card('Taxa de desistência')).toHaveTextContent('0,0%');
    expect(card('Atrasados agora')).toHaveTextContent('3');
    expect(card('Contatos no período')).toHaveTextContent('10');
    expect(card('Mediana até o primeiro contato')).toHaveTextContent('2,5 dias');
    expect(card('Primeiro contato em até 7 dias')).toHaveTextContent('71,4%');
  });

  it('sem novos visitantes no período, taxas e mediana ficam "—"', async () => {
    const none = { count: 0, percent: null };
    await openReports(
      '/relatorios',
      routes(GESTOR_ME, (call) =>
        reportFor(call, {
          newVisitors: 0,
          returnRate: none,
          integrationRate: none,
          dropoutRate: none,
          contacts: { total: 4, medianDaysToFirstContact: null, firstContactWithin7Days: none },
        }),
      ),
    );
    for (const label of ['Taxa de retorno', 'Taxa de integração', 'Taxa de desistência', 'Primeiro contato em até 7 dias']) {
      expect(within(card(label)).getByText('—')).toBeInTheDocument();
      expect(card(label)).toHaveTextContent('Nenhum novo visitante no período');
    }
    expect(within(card('Mediana até o primeiro contato')).getByText('—')).toBeInTheDocument();
    expect(screen.getByText('Nenhum novo visitante no período.')).toBeInTheDocument();
  });

  it('gráficos têm tabela com os mesmos dados; tabela por Responsável para o Gestor', async () => {
    await openReports('/relatorios', routes(GESTOR_ME));
    expect(screen.getByRole('figure', { name: 'Movimentações por status' })).toBeInTheDocument();
    expect(rowsOf(screen.getByRole('table', { name: 'Movimentações por status' }))).toEqual([
      ['Avançou', '5'],
      ['Retrocedeu', '1'],
      ['Concluiu', '2'],
      ['Encerrou', '1'],
    ]);
    expect(rowsOf(screen.getByRole('table', { name: 'Novos visitantes por semana' }))[0]).toEqual(['01/12/2025 a 07/12/2025', '2']);
    // Sem workflow escolhido: um grupo por workflow, só os que têm visitantes.
    expect(rowsOf(screen.getByRole('table', { name: 'Visitantes por etapa (agora)' }))).toEqual([
      ['Primeira visita', 'Integração', '4'],
      ['Contato feito', 'Integração', '2'],
      ['Integrado', 'Integração', '1'],
    ]);
    expect(rowsOf(screen.getByRole('table', { name: 'Tempo médio por etapa' }))).toEqual([
      ['Primeira visita', '2,3 dias', '6'],
      ['Etapa excluída', '10,0 dias', '1'],
    ]);
    expect(rowsOf(screen.getByRole('table', { name: 'Por responsável' }))).toEqual([
      ['Ana Souza', '5', '7', '6', '2'],
      ['Usuário removido', '0', '1', '0', '0'],
      ['Sem responsável', '2', '2', '3', '1'],
    ]);
  });

  it('com um workflow escolhido, as etapas dele e o link dos atrasados no quadro', async () => {
    await openReports(`/relatorios?workflow_id=${WF_MAIN_ID}`, routes(GESTOR_ME));
    expect(rowsOf(screen.getByRole('table', { name: 'Visitantes por etapa (agora)' }))[0]).toEqual(['Primeira visita', '4']);
    expect(within(card('Atrasados agora')).getByRole('link', { name: 'Ver no quadro' })).toHaveAttribute(
      'href',
      `/?workflow=${WF_MAIN_ID}&atrasados=1`,
    );
  });

  it('estado vazio com os filtros em uso e a opção de limpar', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp(
      `/relatorios?tag_ids=${TAG_JOVEM.id}`,
      routes(GESTOR_ME, () => json(200, emptyReport())),
    );
    expect(await screen.findByText('Nenhum dado encontrado para os filtros escolhidos.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Visão geral' })).toBeNull();
    expect(screen.queryByRole('figure')).toBeNull();
    const summary = screen.getByText('Tags', { selector: 'dt' }).closest('dl');
    expect(summary).toHaveTextContent('Dezembro de 2025');
    await waitFor(() => expect(summary).toHaveTextContent('Jovem'));
    const clearButtons = screen.getAllByRole('button', { name: 'Limpar filtros' });
    await user.click(clearButtons.at(-1) as HTMLElement);
    expect(currentLocation()).toBe('/relatorios');
    await expectQuery(calls, { preset: 'month', ref: TODAY_SP });
  });
});
