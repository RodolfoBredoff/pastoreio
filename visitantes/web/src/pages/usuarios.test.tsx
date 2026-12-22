// Página /usuarios (Req. 4.1, 4.3, 4.4, 4.5, 4.8): lista, criação com convite (e o 502 do convite que
// não saiu), edição, desativar e reativar, reenviar convite e remoção com confirmação.
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GESTOR_ME, json, type Call, type Reply } from '../test/fetch';
import { renderApp } from '../test/render-app';

// Com a suíte inteira rodando em paralelo, a primeira carga da página (lazy) passa de 1 s.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

beforeAll(async () => {
  await import('./usuarios');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// Maria é a Gestora logada (GESTOR_ME).
const MARIA = {
  id: 'u-gestor',
  name: 'Maria Gestora',
  email: 'maria@igreja.org',
  phone: null,
  role: 'gestor',
  status: 'active',
  created_at: '2025-01-10T12:00:00.000Z',
  last_seen_at: '2025-12-21T17:03:00.000Z',
};
const ANA = {
  id: 'u-ana',
  name: 'Ana Souza',
  email: 'ana@igreja.org',
  phone: '11987654321',
  role: 'acolhedor',
  status: 'invited',
  created_at: '2025-12-01T12:00:00.000Z',
  last_seen_at: null,
};
const BRUNO = {
  id: 'u-bruno',
  name: 'Bruno Lima',
  email: 'bruno@igreja.org',
  phone: null,
  role: 'acolhedor',
  status: 'deactivated',
  created_at: '2025-02-01T12:00:00.000Z',
  last_seen_at: '2025-11-02T13:00:00.000Z',
};
const CARLA = {
  id: 'u-carla',
  name: 'Carla Dias',
  email: 'carla@igreja.org',
  phone: '11988887777',
  role: 'gestor',
  status: 'invited',
  created_at: '2025-12-22T12:00:00.000Z',
  last_seen_at: null,
};

const INVITE_NOT_SENT = "Usuário criado, mas o convite não foi enviado. Use 'Reenviar convite'.";
const LAST_GESTOR = 'A organização precisa de pelo menos um gestor ativo.';

type Handler = Reply | ((call: Call) => Reply | Promise<Reply>);

function routes(extra: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'GET /api/me': json(200, GESTOR_ME),
    'GET /api/users': json(200, { users: [ANA, BRUNO, MARIA] }),
    ...extra,
  };
}

async function findRow(name: string): Promise<HTMLElement> {
  const list = await screen.findByRole('list', { name: 'Usuários' });
  const row = within(list)
    .getAllByRole('listitem')
    .find((li) => li.querySelector('p > span')?.textContent === name);
  if (row === undefined) throw new Error(`linha de ${name} não encontrada`);
  return row;
}

/** Rótulos visíveis dos botões da linha; o nome acessível de cada um termina com o nome do usuário. */
function actionsOf(row: HTMLElement, name: string): string[] {
  const buttons = within(row).getAllByRole('button');
  for (const button of buttons) expect(button).toHaveAccessibleName(`${button.textContent ?? ''} ${name}`);
  return buttons.map((b) => b.textContent ?? '');
}

function bodiesOf(calls: Call[], method: string, path: string): unknown[] {
  return calls.filter((c) => c.method === method && c.path === path).map((c) => (c.body === undefined ? undefined : JSON.parse(c.body)));
}

async function fillNewUser(values: { name: string; email: string; phone?: string; role?: 'gestor' | 'acolhedor' }) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Novo usuário' }));
  const dialog = screen.getByRole('dialog', { name: 'Novo usuário' });
  await user.type(within(dialog).getByLabelText('Nome'), values.name);
  await user.type(within(dialog).getByLabelText('E-mail'), values.email);
  if (values.phone !== undefined) await user.type(within(dialog).getByLabelText('Telefone'), values.phone);
  if (values.role !== undefined) await user.selectOptions(within(dialog).getByLabelText('Perfil'), values.role);
  await user.click(within(dialog).getByRole('button', { name: 'Criar e enviar convite' }));
  return dialog;
}

describe('/usuarios: lista', () => {
  it('mostra nome, e-mail, perfil, situação e último acesso, com "você" na linha de quem está logado', async () => {
    renderApp('/usuarios', routes());

    const maria = await findRow('Maria Gestora');
    expect(within(maria).getByText('você')).toBeInTheDocument();
    expect(maria).toHaveTextContent('maria@igreja.org');
    expect(within(maria).getByText('Gestor')).toBeInTheDocument();
    expect(within(maria).getByText('Ativo')).toBeInTheDocument();
    // 17:03 UTC é 14:03 em São Paulo
    const time = maria.querySelector('time');
    expect(time).toHaveAttribute('datetime', MARIA.last_seen_at);
    expect(time).toHaveTextContent(/21\/12\/2025.*14:03/);

    const ana = await findRow('Ana Souza');
    expect(within(ana).queryByText('você')).toBeNull();
    expect(within(ana).getByText('Acolhedor')).toBeInTheDocument();
    expect(within(ana).getByText('Convidado')).toBeInTheDocument();
    expect(ana).toHaveTextContent('Nunca acessou');

    const bruno = await findRow('Bruno Lima');
    expect(within(bruno).getByText('Desativado')).toBeInTheDocument();

    // Ordem por nome, como a API
    const names = within(screen.getByRole('list', { name: 'Usuários' }))
      .getAllByRole('listitem')
      .map((li) => li.querySelector('p > span')?.textContent);
    expect(names).toEqual(['Ana Souza', 'Bruno Lima', 'Maria Gestora']);
  });

  it('as ações dependem da situação; reenviar convite só para Convidado', async () => {
    renderApp('/usuarios', routes());
    expect(actionsOf(await findRow('Ana Souza'), 'Ana Souza')).toEqual(['Editar', 'Reenviar convite', 'Desativar', 'Remover']);
    expect(actionsOf(await findRow('Maria Gestora'), 'Maria Gestora')).toEqual(['Editar', 'Desativar', 'Remover']);
    expect(actionsOf(await findRow('Bruno Lima'), 'Bruno Lima')).toEqual(['Editar', 'Reativar', 'Remover']);
    // O nome do usuário entra no nome acessível do botão
    expect(screen.getByRole('button', { name: 'Reenviar convite Ana Souza' })).toBeInTheDocument();
  });
});

describe('/usuarios: novo usuário', () => {
  it('confere os campos antes de enviar e, com 201, acrescenta o usuário convidado', async () => {
    const { calls } = renderApp('/usuarios', routes({ 'POST /api/users': json(201, { user: CARLA }) }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Novo usuário' }));
    const dialog = screen.getByRole('dialog', { name: 'Novo usuário' });

    await user.click(within(dialog).getByRole('button', { name: 'Criar e enviar convite' }));
    const name = within(dialog).getByLabelText('Nome');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription('Informe o nome');
    expect(name).toHaveFocus();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await user.type(name, '  Carla   Dias ');
    await user.type(within(dialog).getByLabelText('E-mail'), 'carla@igreja.org');
    await user.type(within(dialog).getByLabelText('Telefone'), '(11) 98888-7777');
    await user.selectOptions(within(dialog).getByLabelText('Perfil'), 'gestor');
    await user.click(within(dialog).getByRole('button', { name: 'Criar e enviar convite' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodiesOf(calls, 'POST', '/api/users')).toEqual([
      { name: 'Carla Dias', email: 'carla@igreja.org', role: 'gestor', phone: '11988887777' },
    ]);
    const carla = await findRow('Carla Dias');
    expect(within(carla).getByText('Convidado')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Convite enviado para carla@igreja.org.');
  });

  it('502: o usuário foi criado sem o convite; mostra a mensagem da API e o usuário aparece na lista', async () => {
    let users: unknown[] = [ANA, BRUNO, MARIA];
    renderApp(
      '/usuarios',
      routes({
        'GET /api/users': () => json(200, { users }),
        'POST /api/users': () => {
          users = [...users, CARLA];
          return json(502, { error: INVITE_NOT_SENT, user: CARLA });
        },
      }),
    );
    await fillNewUser({ name: 'Carla Dias', email: 'carla@igreja.org', role: 'gestor' });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent(INVITE_NOT_SENT);
    const carla = await findRow('Carla Dias');
    expect(within(carla).getByText('Convidado')).toBeInTheDocument();
    expect(within(carla).getByRole('button', { name: 'Reenviar convite Carla Dias' })).toBeInTheDocument();
  });

  it('e-mail já usado (409 com field) aparece embaixo do campo e o diálogo continua aberto', async () => {
    renderApp('/usuarios', routes({ 'POST /api/users': json(409, { error: 'Este e-mail já está em uso.', field: 'email' }) }));
    const dialog = await fillNewUser({ name: 'Outra Ana', email: 'ANA@igreja.org' });

    const email = await within(dialog).findByLabelText('E-mail');
    await waitFor(() => expect(email).toHaveAccessibleDescription('Este e-mail já está em uso.'));
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveFocus();
    expect(screen.getByRole('dialog', { name: 'Novo usuário' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Criar e enviar convite' })).toBeEnabled();
  });
});

describe('/usuarios: editar, desativar e reativar', () => {
  it('editar envia nome, telefone e perfil e atualiza a linha', async () => {
    const saved = { ...ANA, name: 'Ana Souza Lima', phone: null, role: 'gestor' };
    const { calls } = renderApp('/usuarios', routes({ 'PATCH /api/users/u-ana': json(200, { user: saved }) }));
    const user = userEvent.setup();
    await user.click(within(await findRow('Ana Souza')).getByRole('button', { name: 'Editar Ana Souza' }));
    const dialog = screen.getByRole('dialog', { name: 'Editar usuário' });
    expect(dialog).toHaveAccessibleDescription(/ana@igreja\.org/);
    expect(within(dialog).queryByLabelText('E-mail')).toBeNull();

    const name = within(dialog).getByLabelText('Nome');
    expect(name).toHaveValue('Ana Souza');
    await user.clear(name);
    await user.type(name, 'Ana Souza Lima');
    await user.clear(within(dialog).getByLabelText('Telefone'));
    await user.selectOptions(within(dialog).getByLabelText('Perfil'), 'gestor');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodiesOf(calls, 'PATCH', '/api/users/u-ana')).toEqual([{ name: 'Ana Souza Lima', phone: null, role: 'gestor' }]);
    const row = await findRow('Ana Souza Lima');
    expect(within(row).getByText('Gestor')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Dados de Ana Souza Lima salvos.');
  });

  it('desativar pede confirmação e envia status "deactivated"; reativar envia status "active"', async () => {
    const { calls } = renderApp(
      '/usuarios',
      routes({
        'PATCH /api/users/u-ana': (call) => {
          const body = JSON.parse(call.body ?? '{}') as { status?: string };
          // Ana nunca definiu a senha: ao reativar, volta a Convidado
          return json(200, { user: { ...ANA, status: body.status === 'deactivated' ? 'deactivated' : 'invited' } });
        },
        'PATCH /api/users/u-bruno': json(200, { user: { ...BRUNO, status: 'active' } }),
      }),
    );
    const user = userEvent.setup();

    await user.click(within(await findRow('Ana Souza')).getByRole('button', { name: 'Desativar Ana Souza' }));
    const confirm = screen.getByRole('alertdialog', { name: 'Desativar Ana Souza?' });
    expect(confirm).toHaveAccessibleDescription(/sessões abertas são encerradas/);
    await user.click(within(confirm).getByRole('button', { name: 'Desativar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(within(await findRow('Ana Souza')).getByText('Desativado')).toBeInTheDocument();
    expect(actionsOf(await findRow('Ana Souza'), 'Ana Souza')).toEqual(['Editar', 'Reativar', 'Remover']);

    await user.click(within(await findRow('Ana Souza')).getByRole('button', { name: 'Reativar Ana Souza' }));
    await waitFor(() => expect(within(screen.getByRole('status')).getByText(/convite pendente/)).toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('Reenviar convite');
    expect(within(await findRow('Ana Souza')).getByText('Convidado')).toBeInTheDocument();

    await user.click(within(await findRow('Bruno Lima')).getByRole('button', { name: 'Reativar Bruno Lima' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Acesso de Bruno Lima reativado.'));
    expect(within(await findRow('Bruno Lima')).getByText('Ativo')).toBeInTheDocument();

    expect(bodiesOf(calls, 'PATCH', '/api/users/u-ana')).toEqual([{ status: 'deactivated' }, { status: 'active' }]);
    expect(bodiesOf(calls, 'PATCH', '/api/users/u-bruno')).toEqual([{ status: 'active' }]);
  });
});

describe('/usuarios: reenviar convite', () => {
  it('chama POST /api/users/:id/invite e mostra o resultado; 502 mostra a mensagem da API', async () => {
    let attempt = 0;
    const { calls } = renderApp(
      '/usuarios',
      routes({
        'POST /api/users/u-ana/invite': () =>
          ++attempt === 1
            ? { status: 204 }
            : json(502, { error: 'O convite não foi enviado. Tente de novo em alguns minutos.' }),
      }),
    );
    const user = userEvent.setup();
    const resend = within(await findRow('Ana Souza')).getByRole('button', { name: 'Reenviar convite Ana Souza' });

    await user.click(resend);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Convite reenviado para ana@igreja.org.'));

    await user.click(resend);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('O convite não foi enviado. Tente de novo em alguns minutos.'),
    );
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/users/u-ana/invite')).toHaveLength(2);
  });
});

describe('/usuarios: remover', () => {
  it('pede confirmação; 409 fica no diálogo; com 204 o usuário sai da lista', async () => {
    const { calls } = renderApp(
      '/usuarios',
      routes({
        'DELETE /api/users/u-gestor': json(409, { error: LAST_GESTOR }),
        'DELETE /api/users/u-ana': { status: 204 },
      }),
    );
    const user = userEvent.setup();

    await user.click(within(await findRow('Maria Gestora')).getByRole('button', { name: 'Remover Maria Gestora' }));
    let confirm = screen.getByRole('alertdialog', { name: 'Remover Maria Gestora?' });
    expect(confirm).toHaveAccessibleDescription(/Você perde o acesso/);
    await user.click(within(confirm).getByRole('button', { name: 'Remover' }));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(LAST_GESTOR);
    expect(screen.getByRole('alertdialog', { name: 'Remover Maria Gestora?' })).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await findRow('Maria Gestora')).toBeInTheDocument();

    await user.click(within(await findRow('Ana Souza')).getByRole('button', { name: 'Remover Ana Souza' }));
    confirm = screen.getByRole('alertdialog', { name: 'Remover Ana Souza?' });
    expect(confirm).toHaveAccessibleDescription(/ficam sem Responsável.*nome do autor/);
    await user.click(within(confirm).getByRole('button', { name: 'Remover' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    expect(screen.getByRole('status')).toHaveTextContent('Usuário removido: Ana Souza.');
    const names = within(screen.getByRole('list', { name: 'Usuários' }))
      .getAllByRole('listitem')
      .map((li) => li.querySelector('p > span')?.textContent);
    expect(names).toEqual(['Bruno Lima', 'Maria Gestora']);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/users/u-gestor', '/api/users/u-ana']);
  });
});
