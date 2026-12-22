// Página /tags (Req. 8.1, 8.3, 8.4): catálogo com cor, criar, renomear, mudar a cor, excluir e o 409
// do nome repetido.
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GESTOR_ME, json, type Call, type Reply } from '../test/fetch';
import { renderApp } from '../test/render-app';

// Com a suíte inteira rodando em paralelo, a primeira carga da página (lazy) passa de 1 s.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

beforeAll(async () => {
  await import('./tags');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const JOVEM = { id: 't-jovem', name: 'Jovem', color: 'blue' };
const CASAL = { id: 't-casal', name: 'Casal', color: 'pink' };
const DUPLICATE = 'Já existe um workflow, etapa ou tag com este nome';

type Handler = Reply | ((call: Call) => Reply | Promise<Reply>);

function routes(extra: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'GET /api/me': json(200, GESTOR_ME),
    'GET /api/tags': json(200, { tags: [CASAL, JOVEM] }),
    ...extra,
  };
}

async function rows(): Promise<HTMLElement[]> {
  return within(await screen.findByRole('list', { name: 'Tags' })).getAllByRole('listitem');
}

async function findRow(name: string): Promise<HTMLElement> {
  const row = (await rows()).find((li) => li.querySelector('.break-words')?.textContent === name);
  if (row === undefined) throw new Error(`tag ${name} não encontrada`);
  return row;
}

async function tagNames(): Promise<(string | null | undefined)[]> {
  return (await rows()).map((li) => li.querySelector('.break-words')?.textContent);
}

function bodiesOf(calls: Call[], method: string, path: string): unknown[] {
  return calls.filter((c) => c.method === method && c.path === path).map((c) => (c.body === undefined ? undefined : JSON.parse(c.body)));
}

describe('/tags', () => {
  it('lista as tags com a cor e cria uma nova com nome e cor da paleta', async () => {
    const created = { id: 't-pascoa', name: 'Páscoa 2026', color: 'purple' };
    const { calls } = renderApp('/tags', routes({ 'POST /api/tags': json(201, { tag: created }) }));
    const user = userEvent.setup();

    expect(await tagNames()).toEqual(['Casal', 'Jovem']);
    expect(await findRow('Jovem')).toHaveTextContent('Cor: Azul');
    expect(await findRow('Casal')).toHaveTextContent('Cor: Rosa');

    await user.click(screen.getByRole('button', { name: 'Nova tag' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova tag' });
    await user.click(within(dialog).getByRole('button', { name: 'Criar tag' }));
    const name = within(dialog).getByLabelText('Nome');
    expect(name).toHaveAccessibleDescription(/Informe o nome da tag/);
    expect(name).toHaveFocus();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await user.type(name, 'Páscoa 2026');
    const roxo = within(dialog).getByRole('radio', { name: 'Roxo' });
    await user.click(roxo);
    expect(roxo).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Criar tag' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodiesOf(calls, 'POST', '/api/tags')).toEqual([{ name: 'Páscoa 2026', color: 'purple' }]);
    expect(await tagNames()).toEqual(['Casal', 'Jovem', 'Páscoa 2026']);
    expect(await findRow('Páscoa 2026')).toHaveTextContent('Cor: Roxo');
    expect(screen.getByRole('status')).toHaveTextContent('Tag criada: Páscoa 2026.');
  });

  it('nome repetido (409) aparece embaixo do nome e o diálogo continua aberto', async () => {
    renderApp('/tags', routes({ 'POST /api/tags': json(409, { error: DUPLICATE }) }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nova tag' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova tag' });
    await user.type(within(dialog).getByLabelText('Nome'), 'jovem');
    await user.click(within(dialog).getByRole('button', { name: 'Criar tag' }));

    const name = within(dialog).getByLabelText('Nome');
    await waitFor(() => expect(name).toHaveAccessibleDescription(new RegExp(DUPLICATE)));
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveFocus();
    expect(screen.getByRole('dialog', { name: 'Nova tag' })).toBeInTheDocument();
  });

  it('renomear e mudar a cor enviam só o que mudou; sem mudança, não chama a API', async () => {
    let current = { ...JOVEM };
    const { calls } = renderApp(
      '/tags',
      routes({
        'PATCH /api/tags/t-jovem': (call) => {
          current = { ...current, ...(JSON.parse(call.body ?? '{}') as object) };
          return json(200, { tag: current });
        },
      }),
    );
    const user = userEvent.setup();

    // Renomear
    await user.click(within(await findRow('Jovem')).getByRole('button', { name: 'Editar Jovem' }));
    let dialog = screen.getByRole('dialog', { name: 'Editar tag' });
    const name = within(dialog).getByLabelText('Nome');
    expect(name).toHaveValue('Jovem');
    expect(within(dialog).getByRole('radio', { name: 'Azul' })).toBeChecked();
    await user.clear(name);
    await user.type(name, 'Jovens');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await tagNames()).toEqual(['Casal', 'Jovens']);
    expect(screen.getByRole('status')).toHaveTextContent('Tag salva: Jovens.');

    // Mudar a cor
    await user.click(within(await findRow('Jovens')).getByRole('button', { name: 'Editar Jovens' }));
    dialog = screen.getByRole('dialog', { name: 'Editar tag' });
    await user.click(within(dialog).getByRole('radio', { name: 'Verde' }));
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await findRow('Jovens')).toHaveTextContent('Cor: Verde');

    // Sem mudança
    await user.click(within(await findRow('Jovens')).getByRole('button', { name: 'Editar Jovens' }));
    dialog = screen.getByRole('dialog', { name: 'Editar tag' });
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    expect(bodiesOf(calls, 'PATCH', '/api/tags/t-jovem')).toEqual([{ name: 'Jovens' }, { color: 'green' }]);
  });

  it('excluir pede confirmação, avisa que a tag sai de todos os visitantes e tira a tag da lista', async () => {
    const { calls } = renderApp('/tags', routes({ 'DELETE /api/tags/t-casal': { status: 204 } }));
    const user = userEvent.setup();

    await user.click(within(await findRow('Casal')).getByRole('button', { name: 'Excluir Casal' }));
    const confirm = screen.getByRole('alertdialog', { name: 'Excluir a tag "Casal"?' });
    expect(confirm).toHaveAccessibleDescription(/a tag será removida de todos os visitantes/i);
    await user.click(within(confirm).getByRole('button', { name: 'Excluir' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/tags/t-casal']);
    expect(await tagNames()).toEqual(['Jovem']);
    expect(screen.getByRole('status')).toHaveTextContent('Tag excluída: Casal.');
  });
});
