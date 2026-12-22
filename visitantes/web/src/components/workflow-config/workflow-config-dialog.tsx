// Diálogo de configuração do workflow (tarefa 16.3; Req. 5.1, 5.2, 5.4, 5.5, 5.8–5.12). Só o Gestor.
//
// - `create`: nome e "Usar modelo inicial" (marcado por padrão, com a prévia das etapas de
//   `WORKFLOW_TEMPLATE_STAGES`) → `POST /api/workflows {name, useTemplate}`. Depois de criar, o diálogo
//   continua aberto na edição do workflow novo (o pai pode fechar ao receber `created`).
// - `edit`: renomear (`PATCH /api/workflows/:id`); etapas com edição no lugar (`PATCH .../stages/:id`,
//   só os campos alterados), botões ↑ ↓ (`PUT .../stages/order` com a permutação completa, conferida
//   por `validateOrder`), nova etapa no fim (`POST .../stages`) e exclusão com escolha de destino
//   (delete-stage-dialog.tsx); remover o workflow (`DELETE /api/workflows/:id`), que a API exclui
//   (sem visitantes) ou arquiva (com visitantes). O resultado aparece no próprio diálogo.
//
// Entradas validadas com os esquemas do `shared` antes do envio, com as mesmas mensagens da API.
// Erros 409 (nome repetido) e 422 aparecem embaixo do campo; os outros, no aviso do formulário.
// Uma gravação por vez: enquanto uma está em andamento, os botões de gravar ficam desabilitados e o
// diálogo não fecha. O diálogo guarda a própria cópia do workflow (lida de `workflow` ao abrir) e
// avisa cada mudança aceita pela API em `onChanged`, com o workflow inteiro já atualizado.
// Fica de fora para quem não é Gestor (a API também recusa com 403, Req. 5.13).
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { collapseSpaces } from '@visitantes/shared/names';
import {
  parseInput,
  workflowCreateSchema,
  workflowUpdateSchema,
  type StageCreateInput,
  type StageUpdateInput,
} from '@visitantes/shared/validation';
import { WORKFLOW_TEMPLATE_STAGES } from '@visitantes/shared/workflow-template';
import { api, ApiError, MESSAGES as API_MESSAGES } from '../../api-client';
import { useAuth } from '../../auth-context';
import { cn } from '../../lib/cn';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Dialog } from '../ui/dialog';
import { Input, Label } from '../ui/input';
import { DeleteStageDialog } from './delete-stage-dialog';
import { FieldError, FormAlert, formError, parseError } from './form-errors';
import { AddStageForm, StageRow } from './stage-editor';
import { describeExpectedDays, KIND_LABELS, moveInOrder, sortStages, swatchClass } from './stage-options';
import type { StageJson, WorkflowChangeType, WorkflowConfigDialogProps, WorkflowJson } from './types';

export type { StageJson, WorkflowChangeEvent, WorkflowChangeType, WorkflowConfigDialogProps, WorkflowJson } from './types';

export const WORKFLOW_CONFIG_TEXT = {
  createTitle: 'Novo workflow',
  editTitle: 'Configurar workflow',
  description: 'Defina as etapas (colunas) pelas quais o visitante passa na integração.',
  removeTitle: 'Remover este workflow?',
  removeDescription:
    'Sem visitantes, o workflow é excluído de vez. Com visitantes, ele é arquivado: os dados continuam ' +
    'guardados, o nome fica livre para outro workflow e ele não recebe novos visitantes.',
  deleted: (name: string) => `O workflow “${name}” foi excluído. Ele não tinha visitantes.`,
  archived: (name: string) =>
    `O workflow “${name}” foi arquivado porque tem visitantes. Os dados continuam guardados, o nome ficou ` +
    'livre e ele não recebe novos visitantes.',
} as const;

const workflowPath = (id: string) => `/api/workflows/${encodeURIComponent(id)}`;
const stagesPath = (workflowId: string) => `${workflowPath(workflowId)}/stages`;
const stagePath = (workflowId: string, stageId: string) => `${stagesPath(workflowId)}/${encodeURIComponent(stageId)}`;

type DeleteWorkflowResponse = { outcome: 'deleted' } | { outcome: 'archived'; workflow: WorkflowJson };

export function WorkflowConfigDialog(props: WorkflowConfigDialogProps) {
  const { role } = useAuth();
  if (!props.open || role !== 'gestor') return null;
  if (props.mode === 'edit' && (props.workflow === undefined || props.workflow === null)) return null;
  // Montado só quando aberto: o estado recomeça a cada abertura.
  return <OpenWorkflowConfig {...props} />;
}

/** Uma gravação por vez. `run` não chama `fn` se outra estiver em andamento (resolve `undefined`). */
function useSingleFlight() {
  const current = useRef<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async <T,>(key: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (current.current !== null) return undefined;
    current.current = key;
    setBusy(key);
    try {
      return await fn();
    } finally {
      current.current = null;
      setBusy(null);
    }
  }, []);
  return { busy, run };
}

type View = { kind: 'create' } | { kind: 'edit' } | { kind: 'removed'; outcome: 'deleted' | 'archived' };

function OpenWorkflowConfig({ mode, workflow: initial, onClose, onChanged }: WorkflowConfigDialogProps) {
  const [view, setView] = useState<View>(mode === 'create' ? { kind: 'create' } : { kind: 'edit' });
  const [workflow, setWorkflow] = useState<WorkflowJson | null>(mode === 'edit' ? (initial ?? null) : null);
  const [notice, setNotice] = useState<string | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<StageJson | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { busy, run } = useSingleFlight();
  const formId = useId();
  const stagesHeadingId = useId();
  const stagesHeadingRef = useRef<HTMLHeadingElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Foco depois de uma troca de tela ou de excluir uma etapa, quando nenhum diálogo interno está aberto
  // (o botão que tinha o foco saiu da tela).
  const pendingFocus = useRef<'stages' | 'close' | null>(null);

  useEffect(() => {
    if (pendingFocus.current === null || deleting !== null || confirmRemove) return;
    const target = pendingFocus.current === 'stages' ? stagesHeadingRef.current : closeRef.current;
    pendingFocus.current = null;
    target?.focus();
  });

  const requestClose = (open: boolean) => {
    if (!open && busy === null) onClose();
  };

  const commit = (next: WorkflowJson, type: WorkflowChangeType) => {
    setWorkflow(next);
    onChanged({ type, workflow: next });
  };

  const created = (next: WorkflowJson) => {
    commit(next, 'created');
    setView({ kind: 'edit' });
    setNotice(
      next.stages.length > 0
        ? 'Workflow criado com as etapas do modelo inicial.'
        : 'Workflow criado. Adicione as etapas abaixo.',
    );
    pendingFocus.current = 'stages';
  };

  let title: string;
  let body: ReactNode;
  let footer: ReactNode;
  // Diálogos de confirmação ficam ao lado do principal, e não dentro dele: assim as teclas e cliques
  // deles não passam pelos handlers do diálogo de trás.
  let overlays: ReactNode = null;

  if (view.kind === 'create') {
    title = WORKFLOW_CONFIG_TEXT.createTitle;
    body = <CreateWorkflowForm formId={formId} run={run} onCreated={created} />;
    footer = (
      <>
        <Button variant="outline" disabled={busy !== null} onClick={() => requestClose(false)}>
          Cancelar
        </Button>
        <Button type="submit" form={formId} isLoading={busy === 'create'}>
          Criar workflow
        </Button>
      </>
    );
  } else if (view.kind === 'removed' || workflow === null) {
    // `workflow === null` na edição não acontece (WorkflowConfigDialog não abre sem workflow).
    const outcome = view.kind === 'removed' ? view.outcome : 'deleted';
    const name = workflow?.name ?? '';
    title = WORKFLOW_CONFIG_TEXT.editTitle;
    body = (
      <p role="status" className="rounded-md border border-primary/30 bg-primary/10 px-3 py-2 text-sm">
        {outcome === 'archived' ? WORKFLOW_CONFIG_TEXT.archived(name) : WORKFLOW_CONFIG_TEXT.deleted(name)}
      </p>
    );
    footer = (
      <Button ref={closeRef} onClick={onClose}>
        Fechar
      </Button>
    );
  } else {
    const wf = workflow;
    const locked = busy !== null;

    const saveStage = (stage: StageJson, input: StageUpdateInput) =>
      run(`save:${stage.id}`, async () => {
        setAlert(null);
        setNotice(null);
        const res = await api.patch<{ stage: StageJson }>(stagePath(wf.id, stage.id), input);
        commit({ ...wf, stages: sortStages(wf.stages.map((s) => (s.id === res.stage.id ? res.stage : s))) }, 'stagesChanged');
        setNotice(`Etapa “${res.stage.name}” salva.`);
        return res.stage;
      });

    const addStage = (input: StageCreateInput) =>
      run('add', async () => {
        setAlert(null);
        setNotice(null);
        const res = await api.post<{ stage: StageJson }>(stagesPath(wf.id), input);
        commit({ ...wf, stages: sortStages([...wf.stages, res.stage]) }, 'stagesChanged');
        setNotice(`Etapa “${res.stage.name}” adicionada.`);
        return res.stage;
      });

    const moveStage = (index: number, delta: -1 | 1) => {
      const stageIds = moveInOrder(
        wf.stages.map((s) => s.id),
        index,
        delta,
      );
      if (stageIds === null) return;
      void run('reorder', async () => {
        setAlert(null);
        setNotice(null);
        try {
          const res = await api.put<{ stages: StageJson[] }>(`${stagesPath(wf.id)}/order`, { stage_ids: stageIds });
          commit({ ...wf, stages: sortStages(res.stages) }, 'stagesChanged');
        } catch (error) {
          setAlert(formError(error, []).message);
        }
      });
    };

    const deleteStage = async (stage: StageJson, moveTo: string | null) => {
      await run('deleteStage', async () => {
        setAlert(null);
        setNotice(null);
        const res = await api.delete<{ moved: number; stages: StageJson[] }>(
          stagePath(wf.id, stage.id),
          moveTo === null ? undefined : { query: { move_to: moveTo } },
        );
        const destination = wf.stages.find((s) => s.id === moveTo);
        commit({ ...wf, stages: sortStages(res.stages) }, 'stagesChanged');
        setDeleting(null);
        setNotice(
          res.moved > 0 && destination !== undefined
            ? `Etapa “${stage.name}” excluída. ${res.moved} visitante(s) movido(s) para “${destination.name}”.`
            : `Etapa “${stage.name}” excluída.`,
        );
        pendingFocus.current = 'stages';
      });
    };

    const removeWorkflow = async () => {
      await run('remove', async () => {
        setAlert(null);
        setNotice(null);
        const res = await api.delete<DeleteWorkflowResponse>(workflowPath(wf.id));
        if (res.outcome === 'archived' && typeof res.workflow === 'object' && res.workflow !== null) {
          commit(res.workflow, 'archived');
          setView({ kind: 'removed', outcome: 'archived' });
        } else if (res.outcome === 'deleted') {
          onChanged({ type: 'deleted', workflow: wf });
          setView({ kind: 'removed', outcome: 'deleted' });
        } else {
          throw new ApiError(200, API_MESSAGES.invalidResponse);
        }
        pendingFocus.current = 'close';
      });
    };

    title = WORKFLOW_CONFIG_TEXT.editTitle;
    body = (
      <div className="grid gap-6">
        {wf.archived_at === null ? null : (
          <p className="text-sm text-muted-foreground">
            <Badge variant="secondary" className="mr-2">
              Arquivado
            </Badge>
            Este workflow não recebe novos visitantes.
          </p>
        )}

        <RenameForm
          workflow={wf}
          locked={locked}
          saving={busy === 'rename'}
          run={run}
          onRenamed={(next) => {
            setAlert(null);
            commit(next, 'renamed');
            setNotice('Nome do workflow salvo.');
          }}
        />

        <section aria-labelledby={stagesHeadingId} className="grid gap-3">
          <h3 id={stagesHeadingId} ref={stagesHeadingRef} tabIndex={-1} className="text-sm font-semibold focus:outline-none">
            Etapas
          </h3>
          {wf.stages.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma etapa ainda. Adicione a primeira abaixo.</p>
          ) : (
            <ol aria-labelledby={stagesHeadingId} className="grid gap-3">
              {wf.stages.map((stage, index) => (
                <StageRow
                  key={stage.id}
                  stage={stage}
                  index={index}
                  total={wf.stages.length}
                  locked={locked}
                  saving={busy === `save:${stage.id}`}
                  onSave={saveStage}
                  onMove={moveStage}
                  onDelete={(s) => {
                    setAlert(null);
                    setDeleting(s);
                  }}
                />
              ))}
            </ol>
          )}
          <FormAlert message={alert} />
          <p role="status" className={cn('text-sm text-primary', notice === null && 'sr-only')}>
            {notice}
          </p>
          <AddStageForm count={wf.stages.length} locked={locked} saving={busy === 'add'} onAdd={addStage} />
        </section>

        <section className="grid gap-2 rounded-md border border-destructive/30 p-3">
          <h3 className="text-sm font-semibold">Remover workflow</h3>
          <p className="text-xs text-muted-foreground">{WORKFLOW_CONFIG_TEXT.removeDescription}</p>
          <div>
            <Button variant="outline" className="text-destructive" disabled={locked} onClick={() => setConfirmRemove(true)}>
              Remover workflow
            </Button>
          </div>
        </section>
      </div>
    );
    overlays = (
      <>
        {deleting === null ? null : (
          <DeleteStageDialog
            key={deleting.id}
            stage={deleting}
            destinations={wf.stages.filter((s) => s.id !== deleting.id)}
            onCancel={() => setDeleting(null)}
            onConfirm={(moveTo) => deleteStage(deleting, moveTo)}
          />
        )}
        <ConfirmDialog
          open={confirmRemove}
          onOpenChange={setConfirmRemove}
          title={WORKFLOW_CONFIG_TEXT.removeTitle}
          description={WORKFLOW_CONFIG_TEXT.removeDescription}
          confirmLabel="Remover"
          isDestructive
          onConfirm={removeWorkflow}
        />
      </>
    );
    footer = (
      <Button variant="outline" disabled={locked} onClick={() => requestClose(false)}>
        Fechar
      </Button>
    );
  }

  return (
    <>
      <Dialog
        open
        onOpenChange={requestClose}
        title={title}
        description={view.kind === 'removed' ? undefined : WORKFLOW_CONFIG_TEXT.description}
        footer={footer}
        className="max-w-2xl"
      >
        {body}
      </Dialog>
      {overlays}
    </>
  );
}

type Run = <T>(key: string, fn: () => Promise<T>) => Promise<T | undefined>;

function CreateWorkflowForm({ formId, run, onCreated }: { formId: string; run: Run; onCreated: (workflow: WorkflowJson) => void }) {
  const nameId = useId();
  const nameErrorId = `${nameId}-erro`;
  const templateId = useId();
  const [name, setName] = useState('');
  const [useTemplate, setUseTemplate] = useState(true);
  const [nameError, setNameError] = useState<string | null>(null);
  const [alert, setAlert] = useState<string | null>(null);

  const show = (info: { field: string | null; message: string }) => {
    if (info.field === 'name') {
      setNameError(info.message);
      setAlert(null);
      document.getElementById(nameId)?.focus();
    } else {
      setNameError(null);
      setAlert(info.message);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = parseInput(workflowCreateSchema, { name, useTemplate });
    if (!parsed.ok) {
      show(parseError(parsed, ['name']));
      return;
    }
    setNameError(null);
    setAlert(null);
    await run('create', async () => {
      try {
        const res = await api.post<{ workflow: WorkflowJson }>('/api/workflows', parsed.data);
        onCreated(res.workflow);
      } catch (error) {
        show(formError(error, ['name']));
      }
    });
  };

  return (
    <form id={formId} noValidate onSubmit={(e) => void submit(e)} className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor={nameId}>Nome do workflow</Label>
        <Input
          id={nameId}
          value={name}
          autoComplete="off"
          placeholder="Por exemplo: Integração de visitantes"
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? nameErrorId : undefined}
          onChange={(e) => setName(e.target.value)}
        />
        <FieldError id={nameErrorId} message={nameError} />
      </div>

      <div className="grid gap-3">
        <div className="flex items-center gap-2">
          <input
            id={templateId}
            type="checkbox"
            checked={useTemplate}
            onChange={(e) => setUseTemplate(e.target.checked)}
            className="size-4 shrink-0 accent-primary"
          />
          <Label htmlFor={templateId}>Usar modelo inicial</Label>
        </div>
        {useTemplate ? (
          <ol aria-label="Etapas do modelo inicial" className="grid gap-2 rounded-md border bg-muted/40 p-3">
            {WORKFLOW_TEMPLATE_STAGES.map((stage) => (
              <li key={stage.name} className="flex items-start gap-2 text-sm">
                <span aria-hidden="true" className={cn('mt-1.5 size-3 shrink-0 rounded-full', swatchClass(stage.color))} />
                <span className="min-w-0">
                  <span className="block font-medium">{stage.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {KIND_LABELS[stage.kind]} · {describeExpectedDays(stage.expectedDays)}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">O workflow começa sem etapas. Você adiciona as etapas depois de criar.</p>
        )}
      </div>
      <FormAlert message={alert} />
    </form>
  );
}

type RenameFormProps = {
  workflow: WorkflowJson;
  locked: boolean;
  saving: boolean;
  run: Run;
  onRenamed: (workflow: WorkflowJson) => void;
};

/** Nome do workflow (Req. 5.3): erro de nome repetido ou inválido fica embaixo do campo. */
function RenameForm({ workflow, locked, saving, run, onRenamed }: RenameFormProps) {
  const nameId = useId();
  const errorId = `${nameId}-erro`;
  const [name, setName] = useState(workflow.name);
  const [error, setError] = useState<string | null>(null);
  const unchanged = collapseSpaces(name) === workflow.name;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locked || unchanged) return;
    const parsed = parseInput(workflowUpdateSchema, { name });
    if (!parsed.ok) {
      setError(parsed.message);
      document.getElementById(nameId)?.focus();
      return;
    }
    setError(null);
    await run('rename', async () => {
      try {
        const res = await api.patch<{ workflow: WorkflowJson }>(workflowPath(workflow.id), parsed.data);
        setName(res.workflow.name);
        onRenamed(res.workflow);
      } catch (e) {
        setError(formError(e, ['name']).message);
        document.getElementById(nameId)?.focus();
      }
    });
  };

  return (
    <form noValidate onSubmit={(e) => void submit(e)} className="grid gap-1.5">
      <Label htmlFor={nameId}>Nome do workflow</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id={nameId}
          value={name}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
        />
        <Button type="submit" variant="outline" className="shrink-0" isLoading={saving} disabled={locked || unchanged}>
          Salvar nome
        </Button>
      </div>
      <FieldError id={errorId} message={error} />
    </form>
  );
}
