// Importação de planilha, só para o Gestor (Req. 12.1, 12.2, 12.4–12.6, 12.10, 12.12; a rota fica atrás
// de <RequireRole role="gestor"> em router.tsx e a API recusa o Acolhedor com 403).
//
// Passos:
//  1. Arquivo: lido no navegador (components/import/read-spreadsheet.ts), com os limites de 5 MB e
//     2.000 linhas e a conferência das colunas antes de qualquer envio.
//  2. Destino: workflow ativo, etapa (padrão: a primeira), Responsável opcional, até 5 tags e "Incluir
//     duplicados".
//  3. "Pré-visualizar": `POST /api/imports/preview` com as linhas; a tabela mostra a situação e o
//     motivo de cada uma. Nada é gravado. Trocar o arquivo ou o workflow descarta a prévia (os
//     duplicados dependem do workflow), e é preciso pré-visualizar de novo.
//  4. "Importar": `POST /api/imports`, com o botão desabilitado enquanto a requisição anda; no fim, o
//     resumo com criados e ignorados por motivo e o link para o quadro do workflow.
//
// Antes de cada envio o portal confere o tamanho do corpo JSON (`jsonByteLength`) com o mesmo limite
// de 5 MB da API. Em erro da confirmação a API não deixa nada visível (Req. 12.14); só sem resposta
// (rede) não dá para saber, e a mensagem pede para conferir o quadro.
import { IMPORT_LIMIT_MESSAGE, IMPORT_LIMITS, IMPORT_TAGS_LIMIT_MESSAGE, jsonByteLength } from '@visitantes/shared/import/limits';
import type { RawRow } from '@visitantes/shared/import/types';
import { useId, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { api, ApiError, errorMessage } from '../api-client';
import { isArchived } from '../components/board/board-model';
import type { TagJson, UserOption, WorkflowJson } from '../components/board/types';
import { useResource } from '../components/board/use-resource';
import { IconAlert, IconUpload } from '../components/icons';
import {
  firstStageId,
  ImportSettings,
  type ImportSettingsValue,
  type SettingsErrors,
  type SettingsField,
} from '../components/import/import-settings';
import { ImportSummaryCard } from '../components/import/import-summary';
import {
  plural,
  PREVIEW_PATH,
  rowsToCreate,
  RUN_PATH,
  type ImportResultJson,
  type PreviewJson,
} from '../components/import/import-types';
import { PreviewTable } from '../components/import/preview-table';
import { readSpreadsheet, SPREADSHEET_ACCEPT } from '../components/import/read-spreadsheet';
import { PageHeader } from '../components/page-header';
import { PageLoading } from '../components/page-loading';
import { Button } from '../components/ui/button';
import { Label } from '../components/ui/input';
import { FormError } from '../components/users/form-parts';

type FileState =
  | { status: 'idle' }
  | { status: 'reading'; name: string }
  | { status: 'error'; name: string; message: string }
  | { status: 'ready'; name: string; rows: RawRow[]; lines: number[] };

type PreviewState =
  | { status: 'idle'; stale: boolean }
  | { status: 'loading' }
  | { status: 'ready'; data: PreviewJson; workflowId: string }
  | { status: 'error'; message: string };

type RunState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'error'; message: string }
  | { status: 'done'; result: ImportResultJson; workflowId: string; workflowName: string };

const FIELD_ERRORS: readonly SettingsField[] = ['workflow_id', 'stage_id', 'responsible_id', 'tag_ids'];

const RUN_MESSAGES = {
  nothingCreated: 'Nenhum visitante desta planilha foi criado.',
  unknownOutcome: 'Não foi possível confirmar se a importação terminou. Confira o quadro antes de tentar de novo.',
  notFound: 'Este workflow não existe mais. Recarregue a página e escolha outro.',
  nothingToImport: 'Nenhuma linha será importada: não há linhas válidas (nem duplicados incluídos).',
} as const;

function isFieldError(field: string | null): field is SettingsField {
  return field !== null && (FIELD_ERRORS as readonly string[]).includes(field);
}

/** Mensagem do erro da confirmação (ver o cabeçalho). */
function runErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 0) return RUN_MESSAGES.unknownOutcome;
  if (error instanceof ApiError && error.status === 404) return RUN_MESSAGES.notFound;
  return `${errorMessage(error)} ${RUN_MESSAGES.nothingCreated}`;
}

function previewErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 404) return RUN_MESSAGES.notFound;
  return errorMessage(error);
}

const EMPTY_SETTINGS: ImportSettingsValue = { workflowId: '', stageId: '', responsibleId: '', tagIds: [], includeDuplicates: false };

export default function ImportarPage() {
  const workflowsRes = useResource<{ workflows: WorkflowJson[] }>('/api/workflows');
  const tagsRes = useResource<{ tags: TagJson[] }>('/api/tags');
  const usersRes = useResource<{ users: UserOption[] }>('/api/users/assignable');

  const resources = [workflowsRes, tagsRes, usersRes];
  const failed = resources.find((r) => r.status === 'error');
  const ready = resources.every((r) => r.status === 'ready');

  const header = (
    <PageHeader title="Importar planilha" description="Cadastre visitantes em lote a partir de um arquivo CSV ou XLSX." />
  );

  if (failed !== undefined) {
    return (
      <>
        {header}
        <div role="alert" className="mt-6 rounded-lg border p-6 text-center">
          <IconAlert className="mx-auto size-6 text-destructive" />
          <p className="mt-2 font-medium">Não foi possível carregar os workflows, as tags e os usuários</p>
          <p className="mt-1 text-sm text-muted-foreground">{failed.error}</p>
          <Button className="mt-4" variant="outline" onClick={() => resources.forEach((r) => r.reload())}>
            Tentar de novo
          </Button>
        </div>
      </>
    );
  }
  if (!ready) {
    return (
      <>
        {header}
        <PageLoading />
      </>
    );
  }
  const workflows = (workflowsRes.data?.workflows ?? []).filter((w) => !isArchived(w));
  return (
    <>
      {header}
      {workflows.length === 0 ? (
        <p className="mt-6 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          Nenhum workflow ativo. Crie um workflow no quadro antes de importar.
        </p>
      ) : (
        <ImportFlow workflows={workflows} tags={tagsRes.data?.tags ?? []} users={usersRes.data?.users ?? []} />
      )}
    </>
  );
}

function initialSettings(workflows: readonly WorkflowJson[]): ImportSettingsValue {
  const workflow = workflows.find((w) => w.stages.length > 0);
  return { ...EMPTY_SETTINGS, workflowId: workflow?.id ?? '', stageId: firstStageId(workflow) };
}

function ImportFlow({
  workflows,
  tags,
  users,
}: {
  workflows: readonly WorkflowJson[];
  tags: readonly TagJson[];
  users: readonly UserOption[];
}) {
  const [file, setFile] = useState<FileState>({ status: 'idle' });
  const [settings, setSettings] = useState<ImportSettingsValue>(() => initialSettings(workflows));
  const [fieldErrors, setFieldErrors] = useState<SettingsErrors>({});
  const [preview, setPreview] = useState<PreviewState>({ status: 'idle', stale: false });
  const [run, setRun] = useState<RunState>({ status: 'idle' });
  // Reinicia o campo de arquivo em "Importar outra planilha" e descarta leituras antigas.
  const [inputKey, setInputKey] = useState(0);
  const readGeneration = useRef(0);
  const previewGeneration = useRef(0);
  const fileInputId = useId();
  const fileHintId = `${fileInputId}-dica`;

  const running = run.status === 'running';
  const workflow = workflows.find((w) => w.id === settings.workflowId);
  const rows = file.status === 'ready' ? file.rows : null;
  const previewReady = preview.status === 'ready' && preview.workflowId === settings.workflowId ? preview : null;
  const toCreate = previewReady === null ? 0 : rowsToCreate(previewReady.data.counts, settings.includeDuplicates);

  const discardPreview = () => {
    previewGeneration.current++;
    setPreview((p) => ({ status: 'idle', stale: p.status === 'ready' || (p.status === 'idle' && p.stale) }));
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    if (chosen === undefined) return;
    const current = ++readGeneration.current;
    previewGeneration.current++;
    setPreview({ status: 'idle', stale: false });
    setRun({ status: 'idle' });
    setFile({ status: 'reading', name: chosen.name });
    const result = await readSpreadsheet(chosen);
    if (current !== readGeneration.current) return;
    setFile(
      result.ok
        ? { status: 'ready', name: chosen.name, rows: result.rows, lines: result.lines }
        : { status: 'error', name: chosen.name, message: result.message },
    );
  };

  const changeSettings = (patch: Partial<ImportSettingsValue>) => {
    setRun((r) => (r.status === 'error' ? { status: 'idle' } : r));
    setFieldErrors((errors) => {
      const next = { ...errors };
      if (patch.workflowId !== undefined) delete next.workflow_id;
      if (patch.workflowId !== undefined || patch.stageId !== undefined) delete next.stage_id;
      if (patch.responsibleId !== undefined) delete next.responsible_id;
      if (patch.tagIds !== undefined) delete next.tag_ids;
      return next;
    });
    if (patch.workflowId !== undefined && patch.workflowId !== settings.workflowId) {
      const next = workflows.find((w) => w.id === patch.workflowId);
      setSettings((s) => ({ ...s, ...patch, stageId: firstStageId(next) }));
      discardPreview();
      return;
    }
    setSettings((s) => ({ ...s, ...patch }));
  };

  const runPreview = async () => {
    if (rows === null || settings.workflowId === '') return;
    const body = { workflow_id: settings.workflowId, rows };
    if (jsonByteLength(body) > IMPORT_LIMITS.maxBytes) {
      setPreview({ status: 'error', message: IMPORT_LIMIT_MESSAGE });
      return;
    }
    const current = ++previewGeneration.current;
    setRun({ status: 'idle' });
    setPreview({ status: 'loading' });
    try {
      const data = await api.post<PreviewJson>(PREVIEW_PATH, body);
      if (current === previewGeneration.current) setPreview({ status: 'ready', data, workflowId: body.workflow_id });
    } catch (error) {
      if (current === previewGeneration.current) setPreview({ status: 'error', message: previewErrorMessage(error) });
    }
  };

  const runImport = async () => {
    if (rows === null || previewReady === null || workflow === undefined || running) return;
    if (settings.tagIds.length > IMPORT_LIMITS.maxTags) {
      setFieldErrors((e) => ({ ...e, tag_ids: IMPORT_TAGS_LIMIT_MESSAGE }));
      return;
    }
    const body = {
      workflow_id: settings.workflowId,
      stage_id: settings.stageId,
      responsible_id: settings.responsibleId === '' ? null : settings.responsibleId,
      tag_ids: settings.tagIds,
      include_duplicates: settings.includeDuplicates,
      rows,
    };
    if (jsonByteLength(body) > IMPORT_LIMITS.maxBytes) {
      setRun({ status: 'error', message: IMPORT_LIMIT_MESSAGE });
      return;
    }
    setFieldErrors({});
    setRun({ status: 'running' });
    try {
      const result = await api.post<ImportResultJson>(RUN_PATH, body);
      setRun({ status: 'done', result, workflowId: workflow.id, workflowName: workflow.name });
    } catch (error) {
      const field = error instanceof ApiError ? error.field : null;
      if (isFieldError(field)) setFieldErrors({ [field]: errorMessage(error) });
      setRun({ status: 'error', message: runErrorMessage(error) });
    }
  };

  const restart = () => {
    readGeneration.current++;
    previewGeneration.current++;
    setFile({ status: 'idle' });
    setPreview({ status: 'idle', stale: false });
    setRun({ status: 'idle' });
    setFieldErrors({});
    setInputKey((k) => k + 1);
  };

  if (run.status === 'done') {
    return (
      <ImportSummaryCard
        result={run.result}
        workflowId={run.workflowId}
        workflowName={run.workflowName}
        onRestart={restart}
      />
    );
  }

  return (
    <div className="mt-6 space-y-6">
      <Step number={1} title="Arquivo">
        <div className="space-y-1.5">
          <Label htmlFor={fileInputId}>Planilha (CSV ou XLSX)</Label>
          <div className="flex flex-wrap items-center gap-2">
            <IconUpload className="size-4 text-muted-foreground" />
            <input
              key={inputKey}
              id={fileInputId}
              type="file"
              accept={SPREADSHEET_ACCEPT}
              aria-describedby={fileHintId}
              disabled={running}
              onChange={(e) => void onFile(e)}
              className="max-w-full text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-accent"
            />
          </div>
          <p id={fileHintId} className="text-xs text-muted-foreground">
            A primeira linha precisa ter as colunas nome e telefone; endereço é opcional e as outras colunas são
            ignoradas. No XLSX vale só a primeira aba. Limite: 5 MB e 2.000 linhas.
          </p>
        </div>
        <div role="status" className="text-sm">
          {file.status === 'reading' ? <p className="text-muted-foreground">{`Lendo ${file.name}…`}</p> : null}
          {file.status === 'ready' ? (
            <p>{`${file.name}: ${plural(file.rows.length, 'linha de dados lida', 'linhas de dados lidas')}.`}</p>
          ) : null}
        </div>
        <div role="alert">{file.status === 'error' ? <FormError message={`${file.name}: ${file.message}`} /> : null}</div>
      </Step>

      <Step number={2} title="Destino">
        <ImportSettings
          workflows={workflows}
          tags={tags}
          users={users}
          value={settings}
          errors={fieldErrors}
          disabled={running}
          onChange={changeSettings}
          onTagLimit={() => setFieldErrors((e) => ({ ...e, tag_ids: IMPORT_TAGS_LIMIT_MESSAGE }))}
        />
      </Step>

      <Step number={3} title="Prévia">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant={previewReady === null ? 'default' : 'outline'}
            onClick={() => void runPreview()}
            disabled={rows === null || workflow === undefined || workflow.stages.length === 0 || running}
            isLoading={preview.status === 'loading'}
          >
            Pré-visualizar
          </Button>
          <div role="status" className="text-sm text-muted-foreground">
            {rows === null ? 'Escolha um arquivo para ver a prévia.' : null}
            {rows !== null && preview.status === 'idle' && preview.stale
              ? 'O workflow mudou. Pré-visualize de novo para conferir os duplicados neste workflow.'
              : null}
          </div>
        </div>
        <div role="alert">{preview.status === 'error' ? <FormError message={preview.message} /> : null}</div>
        {previewReady !== null && file.status === 'ready' ? (
          <PreviewTable preview={previewReady.data} lines={file.lines} />
        ) : null}
      </Step>

      {previewReady !== null ? (
        <Step number={4} title="Importar">
          <p className="text-sm">
            {toCreate === 0
              ? RUN_MESSAGES.nothingToImport
              : `${plural(toCreate, 'visitante será criado', 'visitantes serão criados')} em ${workflow?.name ?? ''}.`}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => void runImport()} disabled={toCreate === 0} isLoading={running}>
              {running ? 'Importando…' : 'Importar'}
            </Button>
          </div>
          <div role="alert">{run.status === 'error' ? <FormError message={run.message} /> : null}</div>
        </Step>
      ) : null}
    </div>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3 rounded-lg border p-4 sm:p-5">
      <h2 id={id} className="flex items-center gap-2 font-semibold">
        <span
          aria-hidden="true"
          className="inline-flex size-6 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground"
        >
          {number}
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}
