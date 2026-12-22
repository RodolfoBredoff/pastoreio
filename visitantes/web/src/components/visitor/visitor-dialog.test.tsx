// Diálogo do visitante (Req. 6.1–6.3, 6.7, 6.8, 7.1, 8.5, 9.4, 9.6, 9.7, 9.10, 10.4, 11.1–11.3, 11.5–11.7).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { MESSAGES } from '@visitantes/shared/validation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../auth-context';
import { installFetch, json, type Call } from '../../test/fetch';
import {
  ACOLHEDOR,
  ACOLHEDOR_ID,
  ASSIGNABLE,
  GESTOR,
  GESTOR_ID,
  makeEvent,
  makeNote,
  makeVisitor,
  PAULA_ID,
  STAGES,
  TAG_CASAL,
  TAG_JOVEM,
  uuid,
  WORKFLOW,
} from './test-fixtures';
import type { VisitorDetailJson, VisitorJson } from './types';
import { VisitorDialog, type VisitorDialogProps } from './visitor-dialog';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Routes = Parameters<typeof installFetch>[0];

const VISITOR = makeVisitor();
const VISITOR_PATH = `/api/visitors/${VISITOR.id}`;
const CREATE_PATH = `/api/workflows/${WORKFLOW.id}/visitors`;
const S1 = STAGES[0]!;
const S2 = STAGES[1]!;

function detail(visitor: VisitorJson, extra: Partial<VisitorDetailJson> = {}): VisitorDetailJson {
  return { visitor, notes: [], events: [], ...extra };
}

function renderDialog(props: Partial<VisitorDialogProps>, routes: Routes, me: unknown = GESTOR) {
  const fetch = installFetch({ 'GET /api/me': json(200, me), ...routes });
  const callbacks = {
    onClose: vi.fn<() => void>(),
    onCreated: vi.fn<(visitor: VisitorJson) => void>(),
    onChanged: vi.fn<(visitor: VisitorJson) => void>(),
    onDeleted: vi.fn<(visitorId: string) => void>(),
  };
  render(
    <MemoryRouter>
      <AuthProvider>
        <VisitorDialog
          target={{ kind: 'view', visitorId: VISITOR.id }}
          workflow={WORKFLOW}
          stages={STAGES}
          tags={[TAG_CASAL, TAG_JOVEM]}
          users={(me as typeof GESTOR).user.role === 'gestor' ? ASSIGNABLE : undefined}
          {...callbacks}
          {...props}
        />
      </AuthProvider>
    </MemoryRouter>,
  );
  return { ...fetch, ...callbacks, user: userEvent.setup() };
}

const callsTo = (calls: Call[], method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);
const bodyOf = (call: Call | undefined): unknown => JSON.parse(call?.body ?? 'null');

/** Abre o detalhe e espera os dados chegarem. */
async function openDetail(name = VISITOR.full_name) {
  const dialog = await screen.findByRole('dialog', { name });
  await within(dialog).findByRole('heading', { name: 'Histórico' });
  return dialog;
}

describe('VisitorDialog: cadastro', () => {
  it('Gestor cadastra com a data de hoje em São Paulo e a primeira etapa, e passa para o detalhe', async () => {
    // 02:30 UTC de 01/03 ainda é 28/02 em São Paulo.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T02:30:00.000Z'));
    const created = makeVisitor({ id: uuid(501), full_name: 'Nova Pessoa', phone: '11912345678', tags: [TAG_JOVEM] });
    const { calls, onCreated, user } = renderDialog(
      { target: { kind: 'create' } },
      {
        [`POST ${CREATE_PATH}`]: json(201, { visitor: created }),
        [`GET /api/visitors/${created.id}`]: json(200, detail(created)),
      },
    );

    const dialog = await screen.findByRole('dialog', { name: 'Novo visitante' });
    const form = within(dialog);
    expect(form.getByLabelText('Data da primeira visita')).toHaveValue('2026-02-28');
    expect(form.getByLabelText('Etapa')).toHaveValue(S1.id);
    expect(form.getByLabelText('Responsável')).toHaveValue('');
    expect(form.getByLabelText('Nome')).toHaveFocus();

    await user.type(form.getByLabelText('Nome'), '  Nova   Pessoa ');
    await user.type(form.getByLabelText('Telefone'), '(11) 91234-5678');
    await user.click(form.getByRole('checkbox', { name: 'Jovem' }));
    await user.click(form.getByRole('button', { name: 'Cadastrar visitante' }));

    const view = await screen.findByRole('dialog', { name: 'Nova Pessoa' });
    expect(bodyOf(callsTo(calls, 'POST', CREATE_PATH)[0])).toEqual({
      full_name: 'Nova Pessoa',
      phone: '11912345678',
      email: null,
      address: null,
      first_visit_date: '2026-02-28',
      origin: null,
      notes: null,
      stage_id: S1.id,
      tag_ids: [TAG_JOVEM.id],
      responsible_id: null,
    });
    expect(onCreated).toHaveBeenCalledWith(created);
    expect(within(view).getByText('Visitante cadastrado.')).toHaveFocus();
  });

  it('Acolhedor não vê o campo Responsável e o corpo não leva responsible_id', async () => {
    const created = makeVisitor({ id: uuid(502), full_name: 'Pedro', created_by: ACOLHEDOR_ID });
    const { calls, user } = renderDialog(
      { target: { kind: 'create' } },
      {
        [`POST ${CREATE_PATH}`]: json(201, { visitor: created }),
        [`GET /api/visitors/${created.id}`]: json(200, detail(created)),
      },
      ACOLHEDOR,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Novo visitante' });
    expect(within(dialog).queryByLabelText('Responsável')).toBeNull();
    await user.selectOptions(within(dialog).getByLabelText('Etapa'), 'Contato feito');
    await user.type(within(dialog).getByLabelText('Nome'), 'Pedro');
    await user.click(within(dialog).getByRole('button', { name: 'Cadastrar visitante' }));

    await screen.findByRole('dialog', { name: 'Pedro' });
    const body = bodyOf(callsTo(calls, 'POST', CREATE_PATH)[0]);
    expect(body).not.toHaveProperty('responsible_id');
    expect(body).toMatchObject({ full_name: 'Pedro', stage_id: S2.id, tag_ids: [] });
  });

  it('erros do esquema e do 422 da API aparecem embaixo do campo', async () => {
    const message = 'Escolha como Responsável um usuário ativo da organização.';
    const { calls, onCreated, user } = renderDialog(
      { target: { kind: 'create' } },
      { [`POST ${CREATE_PATH}`]: json(422, { error: message, field: 'responsible_id' }) },
    );
    const dialog = await screen.findByRole('dialog', { name: 'Novo visitante' });
    const name = within(dialog).getByLabelText('Nome');
    const submit = within(dialog).getByRole('button', { name: 'Cadastrar visitante' });

    await user.click(submit);
    expect(name).toHaveAccessibleDescription('Informe o nome do visitante');
    expect(name).toHaveFocus();
    await user.type(name, 'Ana');
    await user.type(within(dialog).getByLabelText('Telefone'), '123');
    await user.click(submit);
    expect(within(dialog).getByLabelText('Telefone')).toHaveAccessibleDescription(
      expect.stringContaining(MESSAGES.phone),
    );
    expect(callsTo(calls, 'POST', CREATE_PATH)).toHaveLength(0);

    await user.clear(within(dialog).getByLabelText('Telefone'));
    await user.selectOptions(within(dialog).getByLabelText('Responsável'), 'Paula Acolhedora');
    await user.click(submit);
    const responsible = within(dialog).getByLabelText('Responsável');
    await waitFor(() => expect(responsible).toHaveAccessibleDescription(message));
    expect(responsible).toHaveFocus();
    expect(bodyOf(callsTo(calls, 'POST', CREATE_PATH)[0])).toMatchObject({ responsible_id: PAULA_ID });
    expect(onCreated).not.toHaveBeenCalled();
  });
});

describe('VisitorDialog: detalhe e permissões', () => {
  it('Acolhedor Responsável que não cadastrou vê o cadastro só para leitura, sem Excluir', async () => {
    const visitor = makeVisitor({ created_by: GESTOR_ID, responsible_id: ACOLHEDOR_ID });
    renderDialog({}, { [`GET ${VISITOR_PATH}`]: json(200, detail(visitor)) }, ACOLHEDOR);

    const dialog = await openDetail();
    const view = within(dialog);
    expect(view.queryByRole('textbox', { name: 'Nome' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Salvar alterações' })).toBeNull();
    expect(view.getByText(/Só quem cadastrou este visitante/)).toBeInTheDocument();
    expect(view.getByText('ana@example.com')).toBeInTheDocument();
    expect(view.getByText('20/02/2026')).toBeInTheDocument();
    expect(view.getByText('Jovem')).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'Excluir visitante' })).toBeNull();
    // Mover e anotar continuam.
    expect(view.getByRole('combobox', { name: 'Etapa' })).toHaveValue(S1.id);
    expect(view.getByRole('textbox', { name: 'Nova anotação' })).toBeInTheDocument();
    // Link do WhatsApp ao lado do telefone (Req. 7.1).
    expect(view.getByText('(11) 98765-4321')).toBeInTheDocument();
    const link = view.getByRole('link', { name: /WhatsApp/ });
    expect(link).toHaveAttribute('href', 'https://wa.me/5511987654321');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('Acolhedor que cadastrou edita o cadastro, mas o Responsável fica só como texto', async () => {
    const visitor = makeVisitor({ created_by: ACOLHEDOR_ID, responsible_id: ACOLHEDOR_ID });
    const saved = { ...visitor, email: 'ana.nova@example.com', tags: [TAG_JOVEM, TAG_CASAL] };
    const { calls, onChanged, user } = renderDialog(
      {},
      {
        [`GET ${VISITOR_PATH}`]: json(200, detail(visitor)),
        [`PATCH ${VISITOR_PATH}`]: json(200, { visitor: saved }),
      },
      ACOLHEDOR,
    );

    const dialog = await openDetail();
    const view = within(dialog);
    expect(view.queryByRole('combobox', { name: 'Responsável' })).toBeNull();
    expect(view.getByText('João Acolhedor', { selector: 'p' })).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'Excluir visitante' })).toBeNull();

    const email = view.getByRole('textbox', { name: 'E-mail' });
    await user.clear(email);
    await user.type(email, 'ana.nova@example.com');
    await user.click(view.getByRole('checkbox', { name: 'Casal' }));
    await user.click(view.getByRole('button', { name: 'Salvar alterações' }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(saved));
    expect(bodyOf(callsTo(calls, 'PATCH', VISITOR_PATH)[0])).toEqual({
      email: 'ana.nova@example.com',
      tag_ids: [TAG_JOVEM.id, TAG_CASAL.id],
    });
    expect(view.getByText('Alterações salvas.')).toBeInTheDocument();
  });

  it('Gestor troca o Responsável; o histórico mostra a troca', async () => {
    const saved = { ...VISITOR, responsible_id: PAULA_ID, responsible_name: 'Paula Acolhedora' };
    let current = detail(VISITOR);
    const { calls, onChanged, user } = renderDialog(
      {},
      {
        [`GET ${VISITOR_PATH}`]: () => json(200, current),
        [`PATCH ${VISITOR_PATH}`]: () => {
          current = detail(saved, {
            events: [
              makeEvent({
                id: uuid(650),
                type: 'responsible_changed',
                from_responsible_name: 'João Acolhedor',
                to_responsible_name: 'Paula Acolhedora',
                created_at: '2026-02-25T12:00:00.000Z',
              }),
            ],
          });
          return json(200, { visitor: saved });
        },
      },
    );

    const dialog = await openDetail();
    const view = within(dialog);
    const select = view.getByRole('combobox', { name: 'Responsável' });
    expect(select).toHaveValue(ACOLHEDOR_ID);
    await user.selectOptions(select, 'Paula Acolhedora');
    await user.click(view.getByRole('button', { name: 'Salvar alterações' }));

    expect(await view.findByText('Responsável alterado de João Acolhedor para Paula Acolhedora')).toBeInTheDocument();
    expect(bodyOf(callsTo(calls, 'PATCH', VISITOR_PATH)[0])).toEqual({ responsible_id: PAULA_ID });
    expect(onChanged).toHaveBeenCalledWith(saved);
    expect(view.getByRole('combobox', { name: 'Responsável' })).toHaveValue(PAULA_ID);
  });

  it('o seletor de etapa chama /move, avisa o quadro e o histórico traz a movimentação', async () => {
    const moved = makeVisitor({ stage_id: S2.id, stage_entered_at: '2026-02-25T12:00:00.000Z' });
    let current = detail(VISITOR);
    const { calls, onChanged, user } = renderDialog(
      {},
      {
        [`GET ${VISITOR_PATH}`]: () => json(200, current),
        [`POST ${VISITOR_PATH}/move`]: () => {
          current = detail(moved, {
            events: [
              makeEvent({
                id: uuid(660),
                type: 'moved',
                from_stage_name: S1.name,
                to_stage_name: S2.name,
                movement_status: 'avancou',
                actor_name: 'Maria Gestora',
                created_at: '2026-02-25T12:00:00.000Z',
              }),
            ],
          });
          return json(200, { visitor: moved });
        },
      },
    );

    const dialog = await openDetail();
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Etapa' }), 'Contato feito');

    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(moved));
    expect(bodyOf(callsTo(calls, 'POST', `${VISITOR_PATH}/move`)[0])).toEqual({ stage_id: S2.id });
    expect(within(dialog).getByRole('combobox', { name: 'Etapa' })).toHaveValue(S2.id);
    expect(await within(dialog).findByText('Movido de “Primeira visita” para “Contato feito” · avançou')).toBeInTheDocument();
    expect(within(dialog).getByText('Visitante movido para “Contato feito”.')).toBeInTheDocument();
  });

  it('erro do /move fica embaixo do seletor e a etapa volta', async () => {
    const { onChanged, user } = renderDialog(
      {},
      {
        [`GET ${VISITOR_PATH}`]: json(200, detail(VISITOR)),
        [`POST ${VISITOR_PATH}/move`]: json(422, { error: 'Etapa de destino inválida', field: 'stage_id' }),
      },
    );
    const dialog = await openDetail();
    const select = within(dialog).getByRole('combobox', { name: 'Etapa' });
    await user.selectOptions(select, 'Integrado');
    await waitFor(() => expect(select).toHaveAccessibleDescription('Etapa de destino inválida'));
    expect(select).toHaveValue(S1.id);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('workflow arquivado: a etapa aparece só como texto', async () => {
    const visitor = makeVisitor({ workflow: { ...WORKFLOW, archived_at: '2026-02-26T10:00:00.000Z' } });
    renderDialog({}, { [`GET ${VISITOR_PATH}`]: json(200, detail(visitor)) });
    const dialog = await openDetail();
    expect(within(dialog).queryByRole('combobox', { name: 'Etapa' })).toBeNull();
    expect(within(dialog).getByText(/Workflow arquivado/)).toBeInTheDocument();
  });
});

describe('VisitorDialog: histórico e anotações', () => {
  const NOTE_JOAO = makeNote({
    id: uuid(701),
    author_id: ACOLHEDOR_ID,
    author_name: 'João Acolhedor',
    body: 'Mandei mensagem de boas-vindas.',
    is_contact: true,
    channel: 'whatsapp',
    created_at: '2026-02-21T12:00:00.000Z',
    edited_at: '2026-02-22T15:30:00.000Z',
  });
  const NOTE_MARIA = makeNote({
    id: uuid(702),
    author_id: GESTOR_ID,
    author_name: 'Maria Gestora',
    body: 'Pediu oração pela família.',
    created_at: '2026-02-24T11:00:00.000Z',
  });
  const EVENTS = [
    makeEvent({
      id: uuid(602),
      type: 'moved',
      from_stage_name: 'Primeira visita',
      to_stage_name: 'Contato feito',
      movement_status: 'avancou',
      actor_id: ACOLHEDOR_ID,
      actor_name: 'João Acolhedor',
      created_at: '2026-02-23T18:00:00.000Z',
    }),
    makeEvent({ id: uuid(601), type: 'created', to_stage_name: 'Primeira visita', created_at: '2026-02-20T13:00:00.000Z' }),
  ];
  const HISTORY = detail(VISITOR, { notes: [NOTE_MARIA, NOTE_JOAO], events: EVENTS });

  const historyItems = (dialog: HTMLElement) =>
    within(within(dialog).getByRole('list', { name: 'Histórico' })).getAllByRole('listitem');

  it('mostra notas e eventos do mais novo para o mais antigo, com autor, data e "editada · data"', async () => {
    renderDialog({}, { [`GET ${VISITOR_PATH}`]: json(200, HISTORY) });
    const dialog = await openDetail();
    const items = historyItems(dialog);

    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent('Maria Gestora');
    expect(items[0]).toHaveTextContent('24/02/2026 08:00');
    expect(items[0]).toHaveTextContent('Pediu oração pela família.');
    expect(items[0]).not.toHaveTextContent('editada');
    expect(items[1]).toHaveTextContent('Movido de “Primeira visita” para “Contato feito” · avançou');
    expect(items[1]).toHaveTextContent('João Acolhedor · 23/02/2026 15:00');
    expect(items[2]).toHaveTextContent('João Acolhedor');
    expect(items[2]).toHaveTextContent('21/02/2026 09:00');
    expect(items[2]).toHaveTextContent('editada · 22/02/2026 12:30');
    expect(items[2]).toHaveTextContent('Contato realizado · WhatsApp');
    expect(items[3]).toHaveTextContent('Cadastrado na etapa “Primeira visita”');
    expect(items[3]).toHaveTextContent('Maria Gestora · 20/02/2026 10:00');
  });

  it.each([
    ['Gestor', GESTOR, 0],
    ['Acolhedor', ACOLHEDOR, 2],
  ])('%s vê "Editar" só nas próprias notas', async (_, me, ownIndex) => {
    renderDialog({}, { [`GET ${VISITOR_PATH}`]: json(200, HISTORY) }, me);
    const dialog = await openDetail();
    const items = historyItems(dialog);
    items.forEach((item, index) => {
      const edit = within(item).queryByRole('button', { name: /^Editar anotação/ });
      if (index === ownIndex) expect(edit).toBeInTheDocument();
      else expect(edit).toBeNull();
    });
  });

  it('o autor edita a própria nota no lugar e ela passa a mostrar "editada"', async () => {
    const edited = { ...NOTE_JOAO, body: 'Mandei mensagem e ele respondeu.', edited_at: '2026-02-26T13:00:00.000Z' };
    const notePath = `/api/notes/${NOTE_JOAO.id}`;
    let current = HISTORY;
    const { calls, user } = renderDialog(
      {},
      {
        [`GET ${VISITOR_PATH}`]: () => json(200, current),
        [`PATCH ${notePath}`]: () => {
          current = { ...HISTORY, notes: [NOTE_MARIA, edited] };
          return json(200, { note: edited });
        },
      },
      ACOLHEDOR,
    );
    const dialog = await openDetail();
    const mine = historyItems(dialog)[2]!;
    await user.click(within(mine).getByRole('button', { name: 'Editar anotação de 21/02/2026 09:00' }));

    const text = within(mine).getByRole('textbox', { name: 'Texto da anotação' });
    expect(text).toHaveValue(NOTE_JOAO.body);
    expect(within(mine).getByRole('checkbox', { name: 'Contato realizado' })).toBeChecked();
    expect(within(mine).getByRole('combobox', { name: 'Canal do contato' })).toHaveValue('whatsapp');
    await user.clear(text);
    await user.type(text, edited.body);
    await user.click(within(mine).getByRole('button', { name: 'Salvar anotação' }));

    await waitFor(() => expect(historyItems(dialog)[2]).toHaveTextContent('editada · 26/02/2026 10:00'));
    expect(bodyOf(callsTo(calls, 'PATCH', notePath)[0])).toEqual({
      body: edited.body,
      is_contact: true,
      channel: 'whatsapp',
    });
    expect(historyItems(dialog)[2]).toHaveTextContent(edited.body);
    expect(within(historyItems(dialog)[2]!).getByRole('button', { name: /^Editar anotação/ })).toHaveFocus();
  });

  it('"Contato realizado" exige o canal antes de enviar', async () => {
    const created = makeNote({
      id: uuid(710),
      body: 'Liguei e combinamos o café.',
      is_contact: true,
      channel: 'ligacao',
      created_at: '2026-02-27T12:00:00.000Z',
    });
    const notesPath = `${VISITOR_PATH}/notes`;
    const { calls, user } = renderDialog(
      {},
      {
        [`GET ${VISITOR_PATH}`]: json(200, detail(VISITOR)),
        [`POST ${notesPath}`]: json(201, { note: created }),
      },
    );
    const dialog = await openDetail();
    const view = within(dialog);
    expect(view.queryByRole('combobox', { name: 'Canal do contato' })).toBeNull();

    await user.type(view.getByRole('textbox', { name: 'Nova anotação' }), created.body);
    await user.click(view.getByRole('checkbox', { name: 'Contato realizado' }));
    await user.click(view.getByRole('button', { name: 'Adicionar anotação' }));
    const channel = view.getByRole('combobox', { name: 'Canal do contato' });
    expect(channel).toHaveAccessibleDescription(MESSAGES.channelRequired);
    expect(channel).toHaveFocus();
    expect(callsTo(calls, 'POST', notesPath)).toHaveLength(0);

    await user.selectOptions(channel, 'Ligação');
    await user.click(view.getByRole('button', { name: 'Adicionar anotação' }));
    await waitFor(() => expect(historyItems(dialog)).toHaveLength(1));
    expect(bodyOf(callsTo(calls, 'POST', notesPath)[0])).toEqual({
      body: created.body,
      is_contact: true,
      channel: 'ligacao',
    });
    expect(historyItems(dialog)[0]).toHaveTextContent('Contato realizado · Ligação');
    expect(view.getByRole('textbox', { name: 'Nova anotação' })).toHaveValue('');
    expect(view.queryByRole('combobox', { name: 'Canal do contato' })).toBeNull();
  });
});

describe('VisitorDialog: excluir', () => {
  it('Gestor exclui depois de confirmar', async () => {
    const { calls, onDeleted, user } = renderDialog(
      {},
      {
        [`GET ${VISITOR_PATH}`]: json(200, detail(VISITOR)),
        [`DELETE ${VISITOR_PATH}`]: json(204),
      },
    );
    const dialog = await openDetail();
    await user.click(within(dialog).getByRole('button', { name: 'Excluir visitante' }));

    const confirm = screen.getByRole('alertdialog', { name: 'Excluir este visitante?' });
    expect(confirm).toHaveTextContent('Ana Souza e todo o histórico');
    expect(callsTo(calls, 'DELETE', VISITOR_PATH)).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Excluir visitante' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Excluir' }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(VISITOR.id));
    expect(callsTo(calls, 'DELETE', VISITOR_PATH)).toHaveLength(1);
  });
});
