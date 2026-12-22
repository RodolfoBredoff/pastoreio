// Diálogo de configuração do workflow (Req. 5.1, 5.2, 5.4, 5.5, 5.8–5.12; 9.10).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { validateOrder } from '@visitantes/shared/movement';
import { MESSAGES } from '@visitantes/shared/validation';
import { WORKFLOW_TEMPLATE_STAGES } from '@visitantes/shared/workflow-template';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../../auth-context';
import { ACOLHEDOR_ME, GESTOR_ME, installFetch, json, type Call } from '../../test/fetch';
import {
  WORKFLOW_CONFIG_TEXT,
  WorkflowConfigDialog,
  type StageJson,
  type WorkflowChangeEvent,
  type WorkflowConfigDialogProps,
  type WorkflowJson,
} from './workflow-config-dialog';

afterEach(() => {
  vi.unstubAllGlobals();
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WF_ID = uuid(100);
const WF_PATH = `/api/workflows/${WF_ID}`;
const DUPLICATE = 'Já existe um workflow, etapa ou tag com este nome';

function templateStages(): StageJson[] {
  return WORKFLOW_TEMPLATE_STAGES.map((s, position) => ({
    id: uuid(position + 1),
    name: s.name,
    position,
    color: s.color,
    expected_days: s.expectedDays,
    kind: s.kind,
  }));
}

function makeWorkflow(overrides: Partial<WorkflowJson> = {}): WorkflowJson {
  return { id: WF_ID, name: 'Integração', archived_at: null, stages: templateStages(), ...overrides };
}

function AuthStatus() {
  return <span data-testid="auth-status">{useAuth().status}</span>;
}

type Routes = Parameters<typeof installFetch>[0];

function renderDialog(props: Partial<WorkflowConfigDialogProps>, routes: Routes = {}, me: unknown = GESTOR_ME) {
  const fetch = installFetch({ 'GET /api/me': json(200, me), ...routes });
  const onChanged = vi.fn<(event: WorkflowChangeEvent) => void>();
  const onClose = vi.fn<() => void>();
  render(
    <MemoryRouter>
      <AuthProvider>
        <AuthStatus />
        <WorkflowConfigDialog
          open
          mode="edit"
          workflow={makeWorkflow()}
          onClose={onClose}
          onChanged={onChanged}
          {...props}
        />
      </AuthProvider>
    </MemoryRouter>,
  );
  return { ...fetch, onChanged, onClose, user: userEvent.setup() };
}

const bodyOf = (call: Call | undefined): unknown => JSON.parse(call?.body ?? 'null');

function callsTo(calls: Call[], method: string, path: string): Call[] {
  return calls.filter((c) => c.method === method && c.path === path);
}

/** Nomes das etapas na ordem da lista do diálogo. */
function stageRowNames(dialog: HTMLElement): (string | null)[] {
  const list = within(dialog).getByRole('list', { name: 'Etapas' });
  return within(list)
    .getAllByRole('form')
    .map((form) => form.getAttribute('aria-label'));
}

describe('WorkflowConfigDialog: criar', () => {
  it('cria com o modelo inicial (marcado por padrão, com prévia) e passa para a edição', async () => {
    const created = makeWorkflow({ name: 'Integração 2026' });
    const { calls, onChanged, user } = renderDialog(
      { mode: 'create', workflow: undefined },
      { 'POST /api/workflows': json(201, { workflow: created }) },
    );
    const dialog = await screen.findByRole('dialog', { name: 'Novo workflow' });

    expect(within(dialog).getByRole('checkbox', { name: 'Usar modelo inicial' })).toBeChecked();
    const preview = within(dialog).getByRole('list', { name: 'Etapas do modelo inicial' });
    const items = within(preview).getAllByRole('listitem');
    expect(items).toHaveLength(WORKFLOW_TEMPLATE_STAGES.length);
    expect(items[0]).toHaveTextContent('Primeira visita');
    expect(items[0]).toHaveTextContent('3 dias');
    expect(items[3]).toHaveTextContent('Integrado');
    expect(items[3]).toHaveTextContent('Concluído (integrado)');

    await user.type(within(dialog).getByLabelText('Nome do workflow'), '  Integração   2026 ');
    await user.click(within(dialog).getByRole('button', { name: 'Criar workflow' }));

    const edit = await screen.findByRole('dialog', { name: 'Configurar workflow' });
    const posts = callsTo(calls, 'POST', '/api/workflows');
    expect(posts).toHaveLength(1);
    expect(bodyOf(posts[0])).toEqual({ name: 'Integração 2026', useTemplate: true });
    expect(onChanged).toHaveBeenCalledWith({ type: 'created', workflow: created });
    expect(stageRowNames(edit)).toEqual(WORKFLOW_TEMPLATE_STAGES.map((s) => `Etapa ${s.name}`));
    expect(within(edit).getByLabelText('Nome do workflow')).toHaveValue('Integração 2026');
  });

  it('nome vazio é barrado no portal; nome repetido (409) aparece embaixo do campo', async () => {
    const { calls, onChanged, user } = renderDialog(
      { mode: 'create', workflow: undefined },
      { 'POST /api/workflows': json(409, { error: DUPLICATE }) },
    );
    const dialog = await screen.findByRole('dialog', { name: 'Novo workflow' });
    const name = within(dialog).getByLabelText('Nome do workflow');
    const submit = within(dialog).getByRole('button', { name: 'Criar workflow' });

    await user.click(submit);
    expect(name).toHaveAccessibleDescription('Informe o nome do workflow');
    expect(callsTo(calls, 'POST', '/api/workflows')).toHaveLength(0);

    await user.click(within(dialog).getByRole('checkbox', { name: 'Usar modelo inicial' }));
    await user.type(name, 'Integração');
    await user.click(submit);

    await waitFor(() => expect(name).toHaveAccessibleDescription(DUPLICATE));
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(bodyOf(callsTo(calls, 'POST', '/api/workflows')[0])).toEqual({ name: 'Integração', useTemplate: false });
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Novo workflow' })).toBeInTheDocument();
  });
});

describe('WorkflowConfigDialog: editar', () => {
  it('renomeia o workflow', async () => {
    const renamed = makeWorkflow({ name: 'Acolhimento' });
    const { calls, onChanged, user } = renderDialog({}, { [`PATCH ${WF_PATH}`]: json(200, { workflow: renamed }) });
    const dialog = await screen.findByRole('dialog', { name: 'Configurar workflow' });
    const name = within(dialog).getByLabelText('Nome do workflow');
    const save = within(dialog).getByRole('button', { name: 'Salvar nome' });
    expect(save).toBeDisabled();

    await user.clear(name);
    await user.type(name, 'Acolhimento');
    await user.click(save);

    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ type: 'renamed', workflow: renamed }));
    expect(bodyOf(callsTo(calls, 'PATCH', WF_PATH)[0])).toEqual({ name: 'Acolhimento' });
    expect(save).toBeDisabled();
  });

  it('edita uma etapa no lugar e envia só os campos alterados', async () => {
    const stageId = uuid(2);
    const path = `${WF_PATH}/stages/${stageId}`;
    const saved: StageJson = { ...templateStages()[1]!, color: 'pink', expected_days: 10 };
    const { calls, onChanged, user } = renderDialog({}, { [`PATCH ${path}`]: json(200, { stage: saved }) });
    const dialog = await screen.findByRole('dialog', { name: 'Configurar workflow' });
    const row = within(dialog).getByRole('form', { name: 'Etapa Contato feito' });

    await user.click(within(row).getByRole('radio', { name: 'Rosa' }));
    const days = within(row).getByLabelText('Prazo esperado (dias)');
    await user.clear(days);
    await user.type(days, '10');
    await user.click(within(row).getByRole('button', { name: 'Salvar etapa' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', path)).toHaveLength(1));
    expect(bodyOf(callsTo(calls, 'PATCH', path)[0])).toEqual({ color: 'pink', expected_days: 10 });
    await waitFor(() => expect(within(row).queryByRole('button', { name: 'Salvar etapa' })).toBeNull());
    expect(row).toHaveTextContent('Em andamento · 10 dias');
    const event = onChanged.mock.calls.at(-1)?.[0];
    expect(event?.type).toBe('stagesChanged');
    expect(event?.workflow.stages[1]).toEqual(saved);
  });

  it('adiciona uma etapa no fim', async () => {
    const created: StageJson = { id: uuid(6), name: 'Batismo', position: 5, color: 'purple', expected_days: 30, kind: 'open' };
    const { calls, onChanged, user } = renderDialog({}, { [`POST ${WF_PATH}/stages`]: json(201, { stage: created }) });
    const dialog = await screen.findByRole('dialog', { name: 'Configurar workflow' });
    const form = within(dialog).getByRole('form', { name: 'Nova etapa' });

    await user.type(within(form).getByLabelText('Nome da etapa'), 'Batismo');
    await user.click(within(form).getByRole('radio', { name: 'Roxo' }));
    await user.type(within(form).getByLabelText('Prazo esperado (dias)'), '30');
    await user.click(within(form).getByRole('button', { name: 'Adicionar etapa' }));

    await within(dialog).findByRole('form', { name: 'Etapa Batismo' });
    expect(bodyOf(callsTo(calls, 'POST', `${WF_PATH}/stages`)[0])).toEqual({
      name: 'Batismo',
      color: 'purple',
      expected_days: 30,
      kind: 'open',
    });
    expect(stageRowNames(dialog).at(-1)).toBe('Etapa Batismo');
    expect(within(form).getByLabelText('Nome da etapa')).toHaveValue('');
    const event = onChanged.mock.calls.at(-1)?.[0];
    expect(event?.type).toBe('stagesChanged');
    expect(event?.workflow.stages.map((s) => s.name)).toEqual([...WORKFLOW_TEMPLATE_STAGES.map((s) => s.name), 'Batismo']);
  });

  it.each(['0', '366', '1.5'])('prazo de %s dias é barrado no portal, com a mensagem da API', async (value) => {
    const { calls, user } = renderDialog({});
    const dialog = await screen.findByRole('dialog', { name: 'Configurar workflow' });
    const form = within(dialog).getByRole('form', { name: 'Nova etapa' });
    const days = within(form).getByLabelText('Prazo esperado (dias)');

    await user.type(within(form).getByLabelText('Nome da etapa'), 'Batismo');
    await user.type(days, value);
    await user.click(within(form).getByRole('button', { name: 'Adicionar etapa' }));

    expect(days).toHaveAttribute('aria-invalid', 'true');
    expect(days).toHaveAccessibleDescription(MESSAGES.expectedDays);
    expect(days).toHaveFocus();
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('reordena com ↑ enviando a permutação exata das etapas', async () => {
    const original = templateStages();
    const byId = new Map(original.map((s) => [s.id, s]));
    const { calls, onChanged, user } = renderDialog(
      {},
      {
        [`PUT ${WF_PATH}/stages/order`]: (call) => {
          const { stage_ids } = JSON.parse(call.body ?? '{}') as { stage_ids: string[] };
          return json(200, { stages: stage_ids.map((sid, position) => ({ ...byId.get(sid)!, position })) });
        },
      },
    );
    const dialog = await screen.findByRole('dialog', { name: 'Configurar workflow' });
    expect(within(dialog).getByRole('button', { name: 'Mover Primeira visita para cima' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Mover Desistiu para baixo' })).toBeDisabled();

    await user.click(within(dialog).getByRole('button', { name: 'Mover Contato feito para cima' }));

    await waitFor(() => expect(stageRowNames(dialog)[0]).toBe('Etapa Contato feito'));
    const sent = (bodyOf(callsTo(calls, 'PUT', `${WF_PATH}/stages/order`)[0]) as { stage_ids: string[] }).stage_ids;
    expect(sent).toEqual([uuid(2), uuid(1), uuid(3), uuid(4), uuid(5)]);
    expect(
      validateOrder(
        original.map((s) => s.id),
        sent,
      ),
    ).toEqual(sent);
    expect(stageRowNames(dialog)[1]).toBe('Etapa Primeira visita');
    expect(onChanged.mock.calls.at(-1)?.[0].workflow.stages.map((s) => s.id)).toEqual(sent);
  });

  it('excluir etapa com visitantes pede o destino e repete com move_to', async () => {
    const stageId = uuid(2);
    const path = `${WF_PATH}/stages/${stageId}`;
    const remaining = templateStages()
      .filter((s) => s.id !== stageId)
      .map((s, position) => ({ ...s, position }));
    const { calls, onChanged, user } = renderDialog(
      {},
      {
        [`DELETE ${path}`]: (call) => {
          const moveTo = new URL(call.url, 'http://localhost').searchParams.get('move_to');
          if (moveTo === null) {
            return json(409, { error: 'Esta etapa tem 3 visitante(s). Escolha para qual etapa movê-los.', visitors: 3 });
          }
          return json(200, { moved: 3, stages: remaining });
        },
      },
    );
    const dialog = await screen.findByRole('dialog', { name: 'Configurar workflow' });
    await user.click(within(dialog).getByRole('button', { name: 'Excluir etapa Contato feito' }));

    const confirm = await screen.findByRole('alertdialog', { name: 'Excluir a etapa “Contato feito”?' });
    await user.click(within(confirm).getByRole('button', { name: 'Excluir etapa' }));
    expect(await within(confirm).findByText('Esta etapa tem 3 visitante(s). Escolha para qual etapa movê-los.')).toBeInTheDocument();

    const select = within(confirm).getByLabelText('Etapa de destino');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Escolha a etapa',
      'Primeira visita',
      'Voltou ao grupo',
      'Integrado',
      'Desistiu',
    ]);

    await user.click(within(confirm).getByRole('button', { name: 'Mover e excluir' }));
    expect(within(confirm).getByRole('alert')).toHaveTextContent('Escolha a etapa de destino');
    expect(callsTo(calls, 'DELETE', path)).toHaveLength(1);

    await user.selectOptions(select, 'Integrado');
    await user.click(within(confirm).getByRole('button', { name: 'Mover e excluir' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const deletes = callsTo(calls, 'DELETE', path);
    expect(deletes.map((c) => c.url)).toEqual([path, `${path}?move_to=${uuid(4)}`]);
    expect(within(dialog).getByText('Etapa “Contato feito” excluída. 3 visitante(s) movido(s) para “Integrado”.')).toBeInTheDocument();
    expect(stageRowNames(dialog)).not.toContain('Etapa Contato feito');
    const event = onChanged.mock.calls.at(-1)?.[0];
    expect(event).toEqual({ type: 'stagesChanged', workflow: makeWorkflow({ stages: remaining }) });
  });

  it.each([
    ['archived', WORKFLOW_CONFIG_TEXT.archived('Integração')],
    ['deleted', WORKFLOW_CONFIG_TEXT.deleted('Integração')],
  ] as const)('remover: a API responde %s e o diálogo explica o resultado', async (outcome, message) => {
    const archived = makeWorkflow({ archived_at: '2026-03-01T12:00:00.000Z' });
    const { onChanged, onClose, user } = renderDialog(
      {},
      { [`DELETE ${WF_PATH}`]: json(200, outcome === 'archived' ? { outcome, workflow: archived } : { outcome }) },
    );
    const dialog = await screen.findByRole('dialog', { name: 'Configurar workflow' });
    await user.click(within(dialog).getByRole('button', { name: 'Remover workflow' }));

    const confirm = await screen.findByRole('alertdialog', { name: 'Remover este workflow?' });
    expect(confirm).toHaveAccessibleDescription(WORKFLOW_CONFIG_TEXT.removeDescription);
    await user.click(within(confirm).getByRole('button', { name: 'Remover' }));

    expect(await within(dialog).findByRole('status')).toHaveTextContent(message);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onChanged).toHaveBeenCalledWith({ type: outcome, workflow: outcome === 'archived' ? archived : makeWorkflow() });

    await user.click(within(dialog).getAllByRole('button', { name: 'Fechar' })[0]!);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('WorkflowConfigDialog: perfil', () => {
  it('não aparece para o Acolhedor', async () => {
    renderDialog({}, {}, ACOLHEDOR_ME);
    await waitFor(() => expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
