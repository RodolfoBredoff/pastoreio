// Página /importar (Req. 12.1, 12.4–12.6, 12.10, 12.12, 9.10): prévia com situação, motivo e
// contagens; trocar o workflow descarta a prévia; limite de 5 tags; confirmação com resumo e link
// para o quadro; Acolhedor não chega à página.
//
// A API falsa classifica a prévia com o `classifyRows` do shared (a mesma regra da API de verdade),
// contra os telefones já "cadastrados" de cada workflow.
import { classifyRows } from '@visitantes/shared/import/classify';
import { IMPORT_LIMIT_MESSAGE, IMPORT_LIMITS } from '@visitantes/shared/import/limits';
import { selectForImport } from '@visitantes/shared/import/select';
import type { RawRow } from '@visitantes/shared/import/types';
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { STAGES, WF_ARCHIVED, WF_MAIN } from '../components/board/test-fixtures';
import type { WorkflowJson } from '../components/board/types';
import { ACOLHEDOR_ME, GESTOR_ME, json, type Call, type Reply } from '../test/fetch';
import { renderApp } from '../test/render-app';

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

beforeAll(async () => {
  await import('./importar');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const WF_JOVENS: WorkflowJson = {
  id: 'wf-jovens',
  name: 'Jovens',
  archived_at: null,
  stages: [{ id: 'j1', name: 'Chegada', position: 0, color: 'blue', expected_days: null, kind: 'open' }],
};
const TAGS = Array.from({ length: 6 }, (_, i) => ({ id: `t-${i + 1}`, name: `Tag ${i + 1}`, color: 'blue' }));
const USERS = [
  { id: 'u-gestor', name: 'Maria Gestora' },
  { id: 'u-acolhedor', name: 'João Acolhedor' },
];
/** Telefones já cadastrados em cada workflow (para a prévia marcar duplicados). */
const EXISTING: Record<string, Set<string>> = { 'wf-1': new Set(['11911112222']), 'wf-jovens': new Set() };

const CSV = [
  'nome;telefone;endereço',
  'Ana Souza;(11) 98888-7777;Rua A, 10',
  ';11977776666;',
  '',
  'Carlos;11 91111-2222;',
].join('\r\n');

type Handler = Reply | ((call: Call) => Reply | Promise<Reply>);

function bodyOf(call: Call): { workflow_id: string; rows: RawRow[]; include_duplicates?: boolean } {
  return JSON.parse(call.body ?? '{}') as { workflow_id: string; rows: RawRow[]; include_duplicates?: boolean };
}

function previewReply(call: Call): Reply {
  const body = bodyOf(call);
  const rows = classifyRows(body.rows, EXISTING[body.workflow_id] ?? new Set());
  const counts = { total: rows.length, valid: 0, invalid: 0, duplicate: 0 };
  for (const row of rows) counts[row.status] += 1;
  return json(200, { rows, counts });
}

function runReply(call: Call): Reply {
  const body = bodyOf(call);
  const rows = classifyRows(body.rows, EXISTING[body.workflow_id] ?? new Set());
  return json(201, { import_id: 'imp-1', ...selectForImport(rows, body.include_duplicates === true).summary });
}

function routes(extra: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'GET /api/me': json(200, GESTOR_ME),
    'GET /api/workflows': json(200, { workflows: [WF_MAIN, WF_JOVENS, WF_ARCHIVED] }),
    'GET /api/tags': json(200, { tags: TAGS }),
    'GET /api/users/assignable': json(200, { users: USERS }),
    'POST /api/imports/preview': previewReply,
    'POST /api/imports': runReply,
    ...extra,
  };
}

function bodies(calls: Call[], path: string): unknown[] {
  return calls.filter((c) => c.method === 'POST' && c.path === path).map((c) => JSON.parse(c.body ?? 'null'));
}

async function uploadCsv(user: ReturnType<typeof userEvent.setup>, content: string, name = 'visitantes.csv') {
  const input = await screen.findByLabelText('Planilha (CSV ou XLSX)');
  await user.upload(input, new File([content], name, { type: 'text/csv' }));
}

/** Linhas da tabela da prévia como [linha, nome, telefone, endereço, situação, motivo]. */
function tableRows(): string[][] {
  const table = screen.getByRole('table');
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((tr) => within(tr).getAllByRole('cell').map((td) => td.textContent ?? ''));
}

function countsOf(): Record<string, string> {
  const list = screen.getByLabelText('Resumo da prévia');
  const out: Record<string, string> = {};
  for (const dt of within(list).getAllByRole('term')) out[dt.textContent ?? ''] = dt.nextElementSibling?.textContent ?? '';
  return out;
}

async function previewFile(user: ReturnType<typeof userEvent.setup>) {
  await uploadCsv(user, CSV);
  expect(await screen.findByText('visitantes.csv: 3 linhas de dados lidas.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Pré-visualizar' }));
  await screen.findByRole('table');
}

describe('/importar', () => {
  it('mostra a prévia com linha da planilha, situação, motivo e contagens, e filtra por situação', async () => {
    const { calls } = renderApp('/importar', routes());
    const user = userEvent.setup();
    // Só os workflows ativos; a etapa começa na primeira
    const workflow = await screen.findByLabelText('Workflow');
    expect(within(workflow).getAllByRole('option').map((o) => o.textContent)).toEqual(['Integração', 'Jovens']);
    expect(screen.getByLabelText('Etapa')).toHaveValue(STAGES[0]?.id);
    expect(screen.getByLabelText('Responsável')).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: /Incluir duplicados/ })).not.toBeChecked();

    await previewFile(user);
    expect(bodies(calls, '/api/imports/preview')).toEqual([
      {
        workflow_id: 'wf-1',
        rows: [
          { name: 'Ana Souza', phone: '(11) 98888-7777', address: 'Rua A, 10' },
          { name: '', phone: '11977776666' },
          { name: 'Carlos', phone: '11 91111-2222' },
        ],
      },
    ]);
    expect(tableRows()).toEqual([
      ['2', 'Ana Souza', '11988887777', 'Rua A, 10', 'Válida', '—'],
      ['3', '—', '11977776666', '—', 'Inválida', 'Nome vazio'],
      ['5', 'Carlos', '11911112222', '—', 'Duplicada', 'Telefone já cadastrado neste workflow'],
    ]);
    expect(countsOf()).toEqual({ Linhas: '3', Válidas: '1', Inválidas: '1', Duplicadas: '1' });
    expect(screen.getByText('1 visitante será criado em Integração.')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Mostrar'), 'invalid');
    expect(tableRows().map((r) => r[1])).toEqual(['—']);
  });

  it('trocar o workflow descarta a prévia e pede outra', async () => {
    const { calls } = renderApp('/importar', routes());
    const user = userEvent.setup();
    await previewFile(user);
    await user.selectOptions(screen.getByLabelText('Workflow'), 'wf-jovens');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Importar' })).not.toBeInTheDocument();
    expect(screen.getByText(/O workflow mudou\. Pré-visualize de novo/)).toBeInTheDocument();
    expect(screen.getByLabelText('Etapa')).toHaveValue('j1');

    await user.click(screen.getByRole('button', { name: 'Pré-visualizar' }));
    await screen.findByRole('table');
    expect(tableRows().map((r) => r[4])).toEqual(['Válida', 'Inválida', 'Válida']);
    expect(bodies(calls, '/api/imports/preview').map((b) => (b as { workflow_id: string }).workflow_id)).toEqual(['wf-1', 'wf-jovens']);
  });

  it('não deixa marcar mais de 5 tags e envia as escolhas na confirmação, com o resumo e o link do quadro', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = renderApp(
      '/importar',
      routes({
        'POST /api/imports': async (call) => {
          await gate;
          return runReply(call);
        },
      }),
    );
    const user = userEvent.setup();
    await previewFile(user);

    for (const tag of TAGS.slice(0, 5)) await user.click(screen.getByRole('checkbox', { name: tag.name }));
    await user.click(screen.getByRole('checkbox', { name: 'Tag 6' }));
    expect(screen.getByRole('checkbox', { name: 'Tag 6' })).not.toBeChecked();
    expect(screen.getByText('Escolha no máximo 5 tags por importação')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Tag 5' }));
    expect(screen.queryByText('Escolha no máximo 5 tags por importação')).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Tag 6' }));

    await user.selectOptions(screen.getByLabelText('Etapa'), 's2');
    await user.selectOptions(screen.getByLabelText('Responsável'), 'u-acolhedor');
    await user.click(screen.getByRole('checkbox', { name: /Incluir duplicados/ }));
    expect(screen.getByText('2 visitantes serão criados em Integração.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Importar' }));
    const busy = await screen.findByRole('button', { name: 'Importando…' });
    expect(busy).toBeDisabled();
    expect(screen.getByLabelText('Workflow')).toBeDisabled();
    release();

    expect(await screen.findByRole('heading', { name: 'Importação concluída' })).toHaveFocus();
    expect(bodies(calls, '/api/imports')).toEqual([
      {
        workflow_id: 'wf-1',
        stage_id: 's2',
        responsible_id: 'u-acolhedor',
        tag_ids: ['t-1', 't-2', 't-3', 't-4', 't-6'],
        include_duplicates: true,
        rows: expect.any(Array),
      },
    ]);
    const summary = screen.getByRole('region', { name: 'Importação concluída' });
    expect(summary).toHaveTextContent('2 visitantes criados em Integração.');
    const values = Object.fromEntries(
      within(summary)
        .getAllByRole('term')
        .map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]),
    );
    expect(values).toEqual({
      'Visitantes criados': '2',
      'Linhas inválidas ignoradas': '1',
      'Duplicados ignorados': '0',
      'Linhas na planilha': '3',
    });
    expect(within(summary).getByRole('link', { name: 'Abrir o quadro' })).toHaveAttribute('href', '/?workflow=wf-1');
  });

  it('mostra o erro da confirmação no campo e diz que nada foi criado', async () => {
    renderApp(
      '/importar',
      routes({ 'POST /api/imports': json(422, { error: 'Uma das tags escolhidas não existe mais.', field: 'tag_ids' }) }),
    );
    const user = userEvent.setup();
    await previewFile(user);
    await user.click(screen.getByRole('checkbox', { name: 'Tag 1' }));
    await user.click(screen.getByRole('button', { name: 'Importar' }));
    const alerts = await screen.findAllByText(/Uma das tags escolhidas não existe mais\./);
    expect(alerts.map((a) => a.textContent)).toEqual([
      'Uma das tags escolhidas não existe mais.',
      'Uma das tags escolhidas não existe mais. Nenhum visitante desta planilha foi criado.',
    ]);
    expect(screen.getByRole('button', { name: 'Importar' })).toBeEnabled();
  });

  it('recusa a planilha sem as colunas obrigatórias, sem chamar a API', async () => {
    const { calls } = renderApp('/importar', routes());
    const user = userEvent.setup();
    await uploadCsv(user, 'Nome,Email\nAna,ana@x.org', 'contatos.csv');
    expect(await screen.findByText('contatos.csv: Colunas obrigatórias ausentes: telefone')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pré-visualizar' })).toBeDisabled();
    await waitFor(() => expect(bodies(calls, '/api/imports/preview')).toEqual([]));
  });

  it('confere o tamanho do corpo antes de enviar: arquivo abaixo de 5 MB que vira mais de 5 MB em JSON', async () => {
    // Windows-1252: cada "ã" tem 1 byte no arquivo e 2 no JSON em UTF-8 (2,8 MB → 5,7 MB).
    const encoder = new TextEncoder();
    const header = encoder.encode('nome;telefone\n');
    const line = new Uint8Array([...new Uint8Array(1400).fill(0xe3), ...encoder.encode(';11988887777\n')]);
    const bytes = new Uint8Array(header.length + 2000 * line.length);
    bytes.set(header);
    for (let i = 0; i < 2000; i++) bytes.set(line, header.length + i * line.length);
    expect(bytes.length).toBeLessThan(IMPORT_LIMITS.maxBytes);
    const { calls } = renderApp('/importar', routes());
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText('Planilha (CSV ou XLSX)'), new File([bytes], 'grande.csv', { type: 'text/csv' }));
    expect(await screen.findByText('grande.csv: 2.000 linhas de dados lidas.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pré-visualizar' }));
    expect(await screen.findByText(IMPORT_LIMIT_MESSAGE)).toBeInTheDocument();
    expect(bodies(calls, '/api/imports/preview')).toEqual([]);
  });

  it('Acolhedor vê "Sem permissão" e a página não carrega nada da importação', async () => {
    const { calls } = renderApp('/importar', { 'GET /api/me': json(200, ACOLHEDOR_ME) });
    expect(await screen.findByRole('heading', { name: 'Sem permissão' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Planilha (CSV ou XLSX)')).not.toBeInTheDocument();
    // Só a sessão (duas vezes por causa do StrictMode): nenhum workflow, tag ou usuário.
    expect(new Set(calls.map((c) => c.path))).toEqual(new Set(['/api/me']));
  });
});
