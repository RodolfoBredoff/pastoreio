// Quadro com os diálogos: visitante (16.2) e configuração do workflow (16.3).
// Req. 5.1, 6.1, 9.8, 9.10, 10.4.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANA, boardOf, BRUNO, CARLA, STAGES as BOARD_STAGES, TAG_JOVEM, WF_MAIN } from '../components/board/test-fixtures';
import type { WorkflowJson } from '../components/board/types';
import { makeVisitor, STAGES, uuid } from '../components/visitor/test-fixtures';
import type { VisitorJson } from '../components/visitor/types';
import { GESTOR_ME, json, type Call } from '../test/fetch';
import { currentLocation, renderApp } from '../test/render-app';

afterEach(() => {
  vi.unstubAllGlobals();
});

type Routes = Parameters<typeof renderApp>[1];

function routes(extra: Routes = {}): Routes {
  return {
    'GET /api/me': json(200, GESTOR_ME),
    'GET /api/workflows': json(200, { workflows: [WF_MAIN] }),
    'GET /api/workflows/wf-1/board': json(200, boardOf(WF_MAIN, [ANA, BRUNO, CARLA])),
    'GET /api/tags': json(200, { tags: [TAG_JOVEM] }),
    'GET /api/users/assignable': json(200, { users: [{ id: 'u-acolhedor', name: 'João Acolhedor' }] }),
    ...extra,
  };
}

/** O cadastro completo de um card do quadro de exemplo (ids curtos, como nos testes do quadro). */
function visitorOf(card: typeof ANA, overrides: Partial<VisitorJson> = {}): VisitorJson {
  const stage = BOARD_STAGES.find((s) => s.id === (overrides.stage_id ?? card.stage_id)) ?? BOARD_STAGES[0]!;
  return makeVisitor({ ...card, workflow: { id: WF_MAIN.id, name: WF_MAIN.name, archived_at: null }, stage, created_by: 'u-gestor', ...overrides });
}

// Primeira carga do quadro (lazy): com a máquina carregada passa de 5 s; o limite do teste é 20 s.
const FIRST_LOAD = { timeout: 15_000 };
const namesIn = (stage: string) =>
  Array.from(screen.getByRole('region', { name: stage }).querySelectorAll('[data-open]'), (el) => el.textContent);
const callsTo = (calls: Call[], method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);

async function openBoard(r: Routes, path = '/') {
  const fetch = renderApp(path, r);
  await screen.findByRole('region', { name: 'Primeira visita' }, FIRST_LOAD);
  return { ...fetch, user: userEvent.setup() };
}

describe('quadro: diálogo do visitante', () => {
  it('o card abre o detalhe, e o seletor de etapa move o card no quadro', async () => {
    const moved = visitorOf(ANA, { stage_id: 's2', stage_entered_at: new Date().toISOString() });
    const { calls, user } = await openBoard(
      routes({
        'GET /api/visitors/v-ana': json(200, { visitor: visitorOf(ANA), notes: [], events: [] }),
        'POST /api/visitors/v-ana/move': json(200, { visitor: moved }),
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Ana Souza' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ana Souza' });
    const stage = await within(dialog).findByRole('combobox', { name: 'Etapa' });
    expect(stage).toHaveValue('s1');
    await user.selectOptions(stage, 'Contato feito');

    await waitFor(() => expect(namesIn('Contato feito')).toContain('Ana Souza'));
    expect(namesIn('Primeira visita')).toEqual(['Bruno Lima']);
    expect(callsTo(calls, 'POST', '/api/visitors/v-ana/move')).toHaveLength(1);

    await user.click(within(dialog).getAllByRole('button', { name: 'Fechar' })[0]!);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('excluir pelo detalhe fecha o diálogo e tira o card do quadro', async () => {
    let deleted = false;
    const { calls, user } = await openBoard(
      routes({
        'GET /api/workflows/wf-1/board': () => json(200, boardOf(WF_MAIN, deleted ? [ANA, CARLA] : [ANA, BRUNO, CARLA])),
        'GET /api/visitors/v-bruno': json(200, { visitor: visitorOf(BRUNO), notes: [], events: [] }),
        'DELETE /api/visitors/v-bruno': () => {
          deleted = true;
          return json(204);
        },
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Bruno Lima' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bruno Lima' });
    await user.click(await within(dialog).findByRole('button', { name: 'Excluir visitante' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Excluir' }));

    await waitFor(() => expect(namesIn('Primeira visita')).toEqual(['Ana Souza']));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(callsTo(calls, 'DELETE', '/api/visitors/v-bruno')).toHaveLength(1);
  });

  it('"Novo visitante" cadastra na primeira etapa do workflow aberto e o quadro recarrega', async () => {
    const wf: WorkflowJson = { id: uuid(100), name: 'Integração', archived_at: null, stages: STAGES };
    const created = makeVisitor({ id: uuid(520), full_name: 'Nova Pessoa', tags: [], responsible_id: null, responsible_name: null });
    let cards: VisitorJson[] = [];
    const { calls, user } = await openBoard({
      ...routes(),
      'GET /api/workflows': json(200, { workflows: [wf] }),
      [`GET /api/workflows/${wf.id}/board`]: () => json(200, boardOf(wf, cards)),
      [`POST /api/workflows/${wf.id}/visitors`]: () => {
        cards = [created];
        return json(201, { visitor: created });
      },
      [`GET /api/visitors/${created.id}`]: json(200, { visitor: created, notes: [], events: [] }),
    });

    await user.click(screen.getByRole('button', { name: 'Novo visitante' }));
    const dialog = await screen.findByRole('dialog', { name: 'Novo visitante' });
    await user.type(within(dialog).getByLabelText('Nome'), 'Nova Pessoa');
    await user.click(within(dialog).getByRole('button', { name: 'Cadastrar visitante' }));

    await screen.findByRole('dialog', { name: 'Nova Pessoa' });
    await waitFor(() => expect(namesIn('Primeira visita')).toEqual(['Nova Pessoa']));
    expect(JSON.parse(callsTo(calls, 'POST', `/api/workflows/${wf.id}/visitors`)[0]?.body ?? '')).toMatchObject({
      stage_id: STAGES[0]?.id,
      responsible_id: null,
    });
  });
});

describe('quadro: diálogo de configuração do workflow', () => {
  it('"Configurar workflow" abre o workflow aberto no quadro para edição', async () => {
    const { user } = await openBoard(routes());

    await user.click(screen.getByRole('button', { name: 'Configurar workflow' }));
    const dialog = await screen.findByRole('dialog', { name: 'Configurar workflow' });
    expect(within(dialog).getByLabelText('Nome do workflow')).toHaveValue('Integração');
    expect(within(dialog).getByRole('list', { name: 'Etapas' })).toBeInTheDocument();

    await user.click(within(dialog).getAllByRole('button', { name: 'Fechar' })[0]!);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('criar um workflow seleciona o workflow novo no quadro', async () => {
    const created: WorkflowJson = { id: 'wf-new', name: 'Jovens 2026', archived_at: null, stages: BOARD_STAGES };
    let list: WorkflowJson[] = [WF_MAIN];
    const { user } = await openBoard(
      routes({
        'GET /api/workflows': () => json(200, { workflows: list }),
        'POST /api/workflows': () => {
          list = [WF_MAIN, created];
          return json(201, { workflow: created });
        },
        'GET /api/workflows/wf-new/board': json(200, boardOf(created, [])),
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Novo workflow' }));
    const dialog = await screen.findByRole('dialog', { name: 'Novo workflow' });
    await user.type(within(dialog).getByLabelText('Nome do workflow'), 'Jovens 2026');
    await user.click(within(dialog).getByRole('button', { name: 'Criar workflow' }));

    await screen.findByRole('dialog', { name: 'Configurar workflow' });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Workflow' })).toHaveValue('wf-new'));
    await waitFor(() => expect(currentLocation()).toBe('/?workflow=wf-new'));
  });

  it('ao fechar depois de excluir o workflow aberto, o quadro passa para outro', async () => {
    const other: WorkflowJson = { id: 'wf-3', name: 'Casais', archived_at: null, stages: BOARD_STAGES };
    let removed = false;
    const { calls, user } = await openBoard(
      routes({
        'GET /api/workflows': () => json(200, { workflows: removed ? [other] : [other, WF_MAIN] }),
        'GET /api/workflows/wf-3/board': json(200, boardOf(other, [])),
        'DELETE /api/workflows/wf-1': () => {
          removed = true;
          return json(200, { outcome: 'deleted' });
        },
      }),
      '/?workflow=wf-1',
    );
    expect(screen.getByRole('combobox', { name: 'Workflow' })).toHaveValue('wf-1');

    await user.click(screen.getByRole('button', { name: 'Configurar workflow' }));
    const dialog = await screen.findByRole('dialog', { name: 'Configurar workflow' });
    await user.click(within(dialog).getByRole('button', { name: 'Remover workflow' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remover' }));
    expect(await within(dialog).findByText(/foi excluído/)).toBeInTheDocument();
    expect(callsTo(calls, 'DELETE', '/api/workflows/wf-1')).toHaveLength(1);

    await user.click(within(dialog).getAllByRole('button', { name: 'Fechar' })[0]!);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(currentLocation()).toBe('/?workflow=wf-3'));
    expect(screen.getByRole('combobox', { name: 'Workflow' })).toHaveValue('wf-3');
  });
});
