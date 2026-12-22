// Quadro kanban (Req. 7.1, 7.4, 8.6, 9.10, 10.1–10.4, 10.6, 10.8–10.10).
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ANA,
  boardOf,
  BRUNO,
  CARLA,
  TAG_CASAL,
  TAG_JOVEM,
  WF_ARCHIVED,
  WF_MAIN,
  WF_NO_STAGES,
} from '../components/board/test-fixtures';
import type { CardJson } from '../components/board/types';
import { ACOLHEDOR_ME, GESTOR_ME, json, type Call, type Reply } from '../test/fetch';
import { currentLocation, renderApp } from '../test/render-app';

afterEach(() => {
  vi.unstubAllGlobals();
});

type Routes = Parameters<typeof renderApp>[1];

function routes(me: unknown, extra: Routes = {}): Routes {
  return {
    'GET /api/me': json(200, me),
    'GET /api/workflows': json(200, { workflows: [WF_MAIN, WF_NO_STAGES, WF_ARCHIVED] }),
    'GET /api/workflows/wf-1/board': json(200, boardOf(WF_MAIN, [ANA, BRUNO, CARLA])),
    'GET /api/workflows/wf-2/board': json(200, boardOf(WF_NO_STAGES, [])),
    'GET /api/workflows/wf-old/board': json(200, boardOf(WF_ARCHIVED, [CARLA])),
    'GET /api/tags': json(200, { tags: [TAG_CASAL, TAG_JOVEM] }),
    'GET /api/users/assignable': json(200, {
      users: [
        { id: 'u-acolhedor', name: 'João Acolhedor' },
        { id: 'u-gestor', name: 'Maria Gestora' },
      ],
    }),
    ...extra,
  };
}

/** Resposta de `POST /move`: o visitante na etapa nova, com os campos do cadastro. */
function moved(card: CardJson, stageId: string): Reply {
  return json(200, {
    visitor: { ...card, stage_id: stageId, stage_entered_at: new Date().toISOString(), days_in_stage: 0, overdue: false, email: null },
  });
}

const column = (stage: string) => screen.getByRole('region', { name: stage });
const cardNames = (root: HTMLElement) => Array.from(root.querySelectorAll('[data-open]'), (el) => el.textContent);
const namesIn = (stage: string) => cardNames(column(stage));
const allNames = () => cardNames(document.body);
const cardOf = (name: string) => {
  const li = screen.getByRole('button', { name }).closest('li');
  if (li === null) throw new Error(`card de ${name} não encontrado`);
  return li;
};
const moveCalls = (calls: Call[]) => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/move'));
/** Texto completo da contagem da coluna (número visível e o complemento para leitor de tela). */
const countOf = (stage: string) =>
  within(column(stage)).getByText((_, el) => el !== null && /^\d+( de \d+)? visitantes?$/.test(el.textContent ?? '')).textContent;

/** Espera da primeira carga: a página é carregada sob demanda (`lazy`), o que demora com a suíte inteira rodando.
 * Com a máquina carregada, 5 s não bastaram; o limite do teste é 20 s (vitest.config.ts). */
const FIRST_LOAD = { timeout: 15_000 };

async function openBoard(path: string, r: Routes) {
  const fetch = renderApp(path, r);
  await screen.findByRole('region', { name: 'Primeira visita' }, FIRST_LOAD);
  return fetch;
}

describe('quadro: colunas e cards', () => {
  it('mostra as etapas em ordem, com a contagem e os cards de cada uma', async () => {
    await openBoard('/', routes(GESTOR_ME));

    expect(screen.getAllByRole('region').map((r) => r.querySelector('h2')?.textContent)).toEqual([
      'Primeira visita',
      'Contato feito',
      'Integrado',
    ]);
    expect(namesIn('Primeira visita')).toEqual(['Ana Souza', 'Bruno Lima']);
    expect(namesIn('Contato feito')).toEqual(['Carla Dias']);
    expect(namesIn('Integrado')).toEqual([]);
    expect(within(column('Primeira visita')).getByRole('list', { name: 'Primeira visita' })).toBeInTheDocument();
    expect(countOf('Primeira visita')).toBe('2 visitantes');
    expect(countOf('Contato feito')).toBe('1 visitante');
    expect(within(column('Integrado')).getByText('Nenhum visitante')).toBeInTheDocument();
    expect(screen.getByText('Prazo: 3 dias')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Workflow' })).toHaveValue('wf-1');
  });

  it('o card tem tags, Responsável, dias na etapa, telefone e o selo Atrasado', async () => {
    await openBoard('/', routes(GESTOR_ME));

    const ana = within(cardOf('Ana Souza'));
    expect(ana.getByText('Jovem')).toHaveClass('bg-orange-100');
    expect(ana.getByText('João Acolhedor')).toBeInTheDocument();
    expect(ana.getByText('5 dias na etapa')).toBeInTheDocument();
    expect(ana.getByText('(11) 98765-4321')).toBeInTheDocument();
    expect(ana.getByText('Atrasado')).toBeInTheDocument();

    const carla = within(cardOf('Carla Dias'));
    expect(carla.getByText('+55 (21) 91234-5678')).toBeInTheDocument();
    expect(carla.getByText('10 dias na etapa')).toBeInTheDocument();
    expect(carla.queryByText('Atrasado')).toBeNull();

    const bruno = within(cardOf('Bruno Lima'));
    expect(bruno.getByText('Sem responsável')).toBeInTheDocument();
    expect(bruno.getByText('1 dia na etapa')).toBeInTheDocument();
    expect(bruno.queryByText('Atrasado')).toBeNull();
  });

  it('o telefone tem o link do WhatsApp em outra aba; sem telefone, sem link', async () => {
    await openBoard('/', routes(GESTOR_ME));

    const ana = within(cardOf('Ana Souza')).getByRole('link', { name: /WhatsApp/ });
    expect(ana).toHaveAttribute('href', 'https://wa.me/5511987654321');
    expect(ana).toHaveAttribute('target', '_blank');
    expect(ana).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(cardOf('Carla Dias')).getByRole('link', { name: /WhatsApp/ })).toHaveAttribute(
      'href',
      'https://wa.me/5521912345678',
    );
    expect(within(cardOf('Bruno Lima')).queryByRole('link')).toBeNull();
  });

  it('os botões das pontas ficam desabilitados', async () => {
    await openBoard('/', routes(GESTOR_ME, { 'GET /api/workflows/wf-1/board': json(200, boardOf(WF_MAIN, [ANA, { ...CARLA, stage_id: 's3' }])) }));

    expect(screen.getByRole('button', { name: 'Ana Souza já está na primeira etapa' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Mover Ana Souza para Contato feito' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Carla Dias já está na última etapa' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Mover Carla Dias para Contato feito' })).toBeEnabled();
  });
});

describe('quadro: movimentação', () => {
  it('→ move na hora, ignora outro clique enquanto a API responde e confirma com a resposta', async () => {
    let release: (reply: Reply) => void = () => {};
    const { calls } = await openBoard(
      '/',
      routes(GESTOR_ME, { 'POST /api/visitors/v-ana/move': () => new Promise<Reply>((resolve) => (release = resolve)) }),
    );
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Mover Ana Souza para Contato feito' }));
    expect(namesIn('Primeira visita')).toEqual(['Bruno Lima']);
    expect(namesIn('Contato feito')).toEqual(['Carla Dias', 'Ana Souza']);
    expect(cardOf('Ana Souza')).toHaveAttribute('aria-busy', 'true');
    expect(within(cardOf('Ana Souza')).queryByText('Atrasado')).toBeNull();
    // O foco segue o card para a coluna nova.
    const next = screen.getByRole('button', { name: 'Mover Ana Souza para Integrado' });
    expect(next).toHaveFocus();

    await user.click(next);
    expect(moveCalls(calls)).toHaveLength(1);
    expect(JSON.parse(moveCalls(calls)[0]?.body ?? '')).toEqual({ stage_id: 's2' });

    release(moved(ANA, 's2'));
    await waitFor(() => expect(cardOf('Ana Souza')).not.toHaveAttribute('aria-busy'));
    expect(namesIn('Contato feito')).toEqual(['Carla Dias', 'Ana Souza']);
    expect(within(cardOf('Ana Souza')).getByText('Entrou hoje')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('← move para a etapa anterior', async () => {
    const { calls } = await openBoard('/', routes(GESTOR_ME, { 'POST /api/visitors/v-carla/move': moved(CARLA, 's1') }));

    await userEvent.click(screen.getByRole('button', { name: 'Mover Carla Dias para Primeira visita' }));
    expect(namesIn('Primeira visita')).toEqual(['Ana Souza', 'Bruno Lima', 'Carla Dias']);
    await waitFor(() => expect(cardOf('Carla Dias')).not.toHaveAttribute('aria-busy'));
    expect(JSON.parse(moveCalls(calls)[0]?.body ?? '')).toEqual({ stage_id: 's1' });
  });

  it.each([
    [json(422, { error: 'Etapa de destino inválida', field: 'stage_id' }), 'Etapa de destino inválida'],
    [json(503, { error: 'O sistema está ocupado. Tente de novo.' }), 'O sistema está ocupado. Tente de novo.'],
  ])('erro da API devolve o card à etapa original e mostra a mensagem (%#)', async (reply, message) => {
    await openBoard('/', routes(GESTOR_ME, { 'POST /api/visitors/v-ana/move': reply }));
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Mover Ana Souza para Contato feito' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível mover Ana Souza.');
    expect(alert).toHaveTextContent(message);
    expect(namesIn('Primeira visita')).toEqual(['Ana Souza', 'Bruno Lima']);
    expect(namesIn('Contato feito')).toEqual(['Carla Dias']);
    expect(within(cardOf('Ana Souza')).getByText('Atrasado')).toBeInTheDocument();
    expect(cardOf('Ana Souza')).not.toHaveAttribute('aria-busy');
    // O foco volta com o card para a coluna de origem.
    expect(screen.getByRole('button', { name: 'Mover Ana Souza para Contato feito' })).toHaveFocus();

    await user.click(within(alert).getByRole('button', { name: 'Fechar aviso' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('arrastar e soltar em outra coluna pede a movimentação para aquela etapa', async () => {
    const { calls } = await openBoard('/', routes(GESTOR_ME, { 'POST /api/visitors/v-bruno/move': moved(BRUNO, 's3') }));
    const data: Record<string, string> = {};
    const dataTransfer = {
      setData: (type: string, value: string) => {
        data[type] = value;
      },
      getData: (type: string) => data[type] ?? '',
      effectAllowed: 'all',
      dropEffect: 'none',
    };

    fireEvent.dragStart(cardOf('Bruno Lima'), { dataTransfer });
    expect(data['text/plain']).toBe('v-bruno');
    // A coluna de origem não aceita o card; as outras aceitam (preventDefault no dragover).
    expect(fireEvent.dragOver(column('Primeira visita'), { dataTransfer })).toBe(true);
    expect(fireEvent.dragOver(column('Integrado'), { dataTransfer })).toBe(false);
    expect(column('Integrado')).toHaveClass('ring-2');
    fireEvent.drop(column('Integrado'), { dataTransfer });

    expect(namesIn('Integrado')).toEqual(['Bruno Lima']);
    expect(column('Integrado')).not.toHaveClass('ring-2');
    await waitFor(() => expect(cardOf('Bruno Lima')).not.toHaveAttribute('aria-busy'));
    expect(moveCalls(calls)).toHaveLength(1);
    expect(moveCalls(calls)[0]?.path).toBe('/api/visitors/v-bruno/move');
    expect(JSON.parse(moveCalls(calls)[0]?.body ?? '')).toEqual({ stage_id: 's3' });
  });
});

describe('quadro: busca e filtros', () => {
  it('busca por nome sem diferença de maiúsculas e acentos, guardando na URL', async () => {
    await openBoard('/', routes(GESTOR_ME));

    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar por nome' }), 'SOUZÁ');
    expect(allNames()).toEqual(['Ana Souza']);
    expect(countOf('Primeira visita')).toBe('1 de 2 visitantes');
    await waitFor(() => expect(currentLocation()).toBe('/?busca=SOUZ%C3%81'));
  });

  it('filtro por tags mostra quem tem qualquer uma das escolhidas', async () => {
    await openBoard('/', routes(GESTOR_ME));
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Tags' }));
    await user.click(screen.getByRole('checkbox', { name: 'Casal' }));
    expect(allNames()).toEqual(['Carla Dias']);
    await user.click(screen.getByRole('checkbox', { name: 'Jovem' }));
    expect(allNames()).toEqual(['Ana Souza', 'Carla Dias']);
    await waitFor(() => expect(currentLocation()).toBe('/?tag=t-casal&tag=t-jovem'));
    expect(screen.getByRole('button', { name: 'Tags (2 selecionadas)' })).toBeInTheDocument();
  });

  it('"Somente atrasados" mostra só os Atrasados', async () => {
    await openBoard('/', routes(GESTOR_ME));

    await userEvent.click(screen.getByRole('checkbox', { name: 'Somente atrasados (1)' }));
    expect(allNames()).toEqual(['Ana Souza']);
    await waitFor(() => expect(currentLocation()).toBe('/?atrasados=1'));
  });

  it('filtros vêm da URL ao abrir e "Limpar filtros" tira todos', async () => {
    await openBoard('/?workflow=wf-1&busca=a&tag=t-jovem&tag=t-casal&atrasados=1', routes(GESTOR_ME));

    expect(screen.getByRole('searchbox', { name: 'Buscar por nome' })).toHaveValue('a');
    expect(screen.getByRole('checkbox', { name: /Somente atrasados/ })).toBeChecked();
    expect(allNames()).toEqual(['Ana Souza']);

    await userEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    expect(allNames()).toEqual(['Ana Souza', 'Bruno Lima', 'Carla Dias']);
    await waitFor(() => expect(currentLocation()).toBe('/?workflow=wf-1'));
  });

  it('Gestor filtra por Responsável, inclusive "Sem responsável"', async () => {
    await openBoard('/', routes(GESTOR_ME));
    const user = userEvent.setup();
    const select = screen.getByRole('combobox', { name: 'Responsável' });

    await user.selectOptions(select, 'Sem responsável');
    expect(allNames()).toEqual(['Bruno Lima']);
    await waitFor(() => expect(currentLocation()).toBe('/?responsavel=nenhum'));

    await user.selectOptions(select, 'João Acolhedor');
    expect(allNames()).toEqual(['Ana Souza']);

    await user.selectOptions(select, 'Todos os responsáveis');
    expect(allNames()).toEqual(['Ana Souza', 'Bruno Lima', 'Carla Dias']);
  });

  it('nenhum card nos filtros mostra o aviso', async () => {
    await openBoard('/?busca=zzz', routes(GESTOR_ME));
    expect(allNames()).toEqual([]);
    expect(screen.getByText('Nenhum visitante corresponde aos filtros.')).toBeInTheDocument();
  });
});

describe('quadro: perfis', () => {
  it('Gestor vê "Novo workflow", "Configurar workflow" e "Novo visitante"', async () => {
    const { calls } = await openBoard('/', routes(GESTOR_ME));
    expect(screen.getByRole('button', { name: 'Novo workflow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Configurar workflow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Novo visitante' })).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.path === '/api/users/assignable')).toBe(true));
  });

  it('Acolhedor não vê ações de Gestor nem o filtro de Responsável (mesmo com ele na URL)', async () => {
    const { calls } = await openBoard(
      '/?responsavel=nenhum',
      routes(ACOLHEDOR_ME, { 'GET /api/workflows/wf-1/board': json(200, boardOf(WF_MAIN, [ANA])) }),
    );

    expect(allNames()).toEqual(['Ana Souza']);
    expect(screen.queryByRole('combobox', { name: 'Responsável' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Novo workflow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Configurar workflow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Novo visitante' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mover Ana Souza para Contato feito' })).toBeEnabled();
    expect(calls.some((c) => c.path === '/api/users/assignable')).toBe(false);
  });
});

describe('quadro: workflows e estados vazios', () => {
  it('trocar de workflow carrega o quadro dele e guarda na URL', async () => {
    await openBoard('/', routes(GESTOR_ME));

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Workflow' }), 'Jovens');
    expect(
      await screen.findByText('Este workflow ainda não tem etapas. Use "Configurar workflow" para adicioná-las.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Novo visitante' })).toBeNull();
    await waitFor(() => expect(currentLocation()).toBe('/?workflow=wf-2'));
  });

  it('workflow arquivado abre só para consulta', async () => {
    renderApp('/?workflow=wf-old', routes(GESTOR_ME));

    await screen.findByRole('region', { name: 'Contato feito' }, FIRST_LOAD);
    expect(screen.getByText(/Este workflow está arquivado/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Workflow' })).toHaveValue('wf-old');
    expect(namesIn('Contato feito')).toEqual(['Carla Dias']);
    expect(cardOf('Carla Dias')).toHaveAttribute('draggable', 'false');
    expect(screen.queryByRole('button', { name: /^Mover / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Novo visitante' })).toBeNull();
  });

  it('workflow sem visitantes mostra as colunas vazias e a dica', async () => {
    await openBoard('/', routes(GESTOR_ME, { 'GET /api/workflows/wf-1/board': json(200, boardOf(WF_MAIN, [])) }));
    expect(screen.getByText(/Nenhum visitante neste workflow ainda/)).toBeInTheDocument();
    expect(screen.getAllByText('Nenhum visitante')).toHaveLength(3);
  });

  it.each([
    [GESTOR_ME, 'Nenhum workflow criado. Crie o primeiro para começar a acompanhar os visitantes.', true],
    [ACOLHEDOR_ME, 'Nenhum workflow disponível. Peça ao gestor de acolhimento para criar um.', false],
  ])('sem workflows mostra o estado vazio do perfil (%#)', async (me, text, hasButton) => {
    renderApp('/', routes(me, { 'GET /api/workflows': json(200, { workflows: [] }) }));
    expect(await screen.findByText(text, {}, FIRST_LOAD)).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Novo workflow' })).toHaveLength(hasButton ? 1 : 0);
    expect(screen.queryByRole('combobox', { name: 'Workflow' })).toBeNull();
  });

  it('erro ao carregar o quadro mostra a mensagem e "Tentar de novo" carrega outra vez', async () => {
    let fail = true;
    renderApp(
      '/',
      routes(GESTOR_ME, {
        'GET /api/workflows/wf-1/board': () =>
          fail ? json(500, { error: 'Erro interno. Tente novamente.' }) : json(200, boardOf(WF_MAIN, [BRUNO])),
      }),
    );

    const alert = await screen.findByRole('alert', {}, FIRST_LOAD);
    expect(alert).toHaveTextContent('Erro interno. Tente novamente.');
    fail = false;
    await userEvent.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('region', { name: 'Primeira visita' })).toBeInTheDocument();
    expect(allNames()).toEqual(['Bruno Lima']);
  });
});
