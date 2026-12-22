// Detalhe do visitante aberto pelo card do quadro (Req. 6.2, 6.8, 7.1, 8.5, 9.3–9.10, 10.4, 11).
//
// O que cada perfil vê (as mesmas regras do `authorize` da API; quem decide é a API):
// - Gestor: edita o cadastro, as tags e o Responsável, move de etapa, anota e exclui (com confirmação).
// - Acolhedor Responsável que cadastrou o visitante: edita o cadastro e as tags; o Responsável aparece
//   só como texto (Req. 9.4, 9.6).
// - Acolhedor Responsável que não cadastrou: cadastro só para leitura (Req. 9.4).
// - Todos: seletor de etapa (`POST /move`, Req. 10.4), telefone com o link do WhatsApp (Req. 7.1),
//   histórico e anotações (history-panel.tsx). No workflow arquivado o seletor fica só para leitura,
//   como os cards do quadro.
// Cada gravação aceita volta para o quadro por `onChanged` (o card muda na hora) e busca o detalhe de
// novo, para o histórico trazer o evento novo. Enquanto uma gravação roda, o diálogo não fecha.
import { useCallback, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Actor } from '@visitantes/shared/policy';
import { parseInput, visitorUpdateSchema } from '@visitantes/shared/validation';
import { whatsappLink } from '@visitantes/shared/whatsapp';
import { api, ApiError, errorMessage } from '../../api-client';
import { cn } from '../../lib/cn';
import { IconMessage } from '../board/board-icons';
import { responsibleOptions as responsibleChoices, tagOptions as tagChoices } from '../board/board-model';
import { formatPhone } from '../board/format';
import { TagBadge } from '../board/tag-badge';
import type { StageJson, TagJson, UserOption } from '../board/types';
import { IconSpinner } from '../icons';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Dialog } from '../ui/dialog';
import { FormError, SelectField, useFocusFirstError } from '../users/form-parts';
import { FIELD_ORDER, fieldOf, useFieldRefs, VisitorFormFields, type FieldErrors } from './fields';
import { HistoryPanel, type Track } from './history-panel';
import type { NoteJson, VisitorJson } from './types';
import { useVisitorDetail } from './use-visitor-detail';
import {
  formatCalendarDate,
  formatDateTime,
  formValuesOf,
  historyOf,
  visitorPatch,
  visitorPermissions,
  type VisitorFormValues,
} from './visitor-model';

export const VISITOR_TEXT = {
  deleteTitle: 'Excluir este visitante?',
  deleteDescription: (name: string) =>
    `${name} e todo o histórico (anotações e eventos) serão apagados de vez. Esta ação não pode ser desfeita.`,
  readOnly: 'Só quem cadastrou este visitante ou um gestor de acolhimento pode alterar o cadastro.',
  archived: 'Workflow arquivado: o visitante não muda de etapa.',
  created: 'Visitante cadastrado.',
  saved: 'Alterações salvas.',
  nothingToSave: 'Nenhuma alteração para salvar.',
  dateRequired: 'Informe a data da primeira visita',
} as const;

export type VisitorDetailsDialogProps = {
  me: Actor;
  visitorId: string;
  /** Etapas do workflow aberto no quadro, em ordem. */
  stages: readonly StageJson[];
  /** Catálogo de tags (`GET /api/tags`). */
  tagCatalog: readonly TagJson[] | undefined;
  /** Quem pode ser Responsável (`GET /api/users/assignable`, só Gestor). */
  assignable: readonly UserOption[] | undefined;
  /** Mostra "Visitante cadastrado." e põe o foco nele (logo depois do "Novo visitante"). */
  justCreated: boolean;
  onClose: () => void;
  onChanged: (visitor: VisitorJson) => void;
  onDeleted: (visitorId: string) => void;
};

export function VisitorDetailsDialog({
  me,
  visitorId,
  stages,
  tagCatalog,
  assignable,
  justCreated,
  onClose,
  onChanged,
  onDeleted,
}: VisitorDetailsDialogProps) {
  const state = useVisitorDetail(visitorId);
  const [pending, setPending] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const createdRef = useRef<HTMLParagraphElement>(null);

  const track: Track = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    setPending((n) => n + 1);
    try {
      return await fn();
    } finally {
      setPending((n) => n - 1);
    }
  }, []);

  const requestClose = (open: boolean) => {
    if (!open && pending === 0) onClose();
  };

  const visitor = state.detail?.visitor ?? null;
  const permissions = visitor === null ? null : visitorPermissions(me, visitor);

  const applyVisitor = (next: VisitorJson) => {
    state.update((d) => ({ ...d, visitor: next }));
    onChanged(next);
    state.reload();
  };

  let body: ReactNode;
  if (state.detail === null || visitor === null || permissions === null) {
    body =
      state.status === 'error' ? (
        <div className="grid gap-3">
          <FormError message={state.error} />
          {state.notFound ? null : (
            <div>
              <Button variant="outline" size="sm" onClick={state.reload}>
                Tentar de novo
              </Button>
            </div>
          )}
        </div>
      ) : (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <IconSpinner className="size-4 animate-spin" />
          Carregando visitante…
        </p>
      );
  } else {
    const detail = state.detail;
    body = (
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="grid min-w-0 content-start gap-6">
          <Summary visitor={visitor} stages={stages} canMove={permissions.move} track={track} onMoved={applyVisitor} />
          {permissions.edit ? (
            <EditForm
              visitor={visitor}
              canChangeResponsible={permissions.changeResponsible}
              tagOptions={tagChoices(tagCatalog, [visitor])}
              responsibleOptions={responsibleChoices(assignable, [visitor])}
              track={track}
              onSaved={applyVisitor}
            />
          ) : (
            <ReadOnlyData visitor={visitor} />
          )}
        </div>
        <HistoryPanel
          me={me}
          visitorId={visitor.id}
          items={historyOf(detail)}
          canAnnotate={permissions.annotate}
          track={track}
          onNoteCreated={(note) => state.update((d) => ({ ...d, notes: [note, ...d.notes] }))}
          onNoteUpdated={(note: NoteJson) => {
            state.update((d) => ({ ...d, notes: d.notes.map((n) => (n.id === note.id ? note : n)) }));
            // A edição grava o evento "Anotação editada".
            state.reload();
          }}
        />
      </div>
    );
  }

  const description =
    visitor === null
      ? undefined
      : `${visitor.workflow.name} · cadastrado${visitor.created_by_name === null ? '' : ` por ${visitor.created_by_name}`} em ${formatDateTime(new Date(visitor.created_at))}`;

  return (
    <>
      <Dialog
        open
        onOpenChange={requestClose}
        title={visitor?.full_name ?? 'Visitante'}
        description={description}
        className="max-w-5xl"
        closeOnBackdropClick={false}
        initialFocus={justCreated ? createdRef : undefined}
        footer={
          <>
            {permissions?.delete ? (
              <Button
                variant="outline"
                className="text-destructive sm:mr-auto"
                disabled={pending > 0}
                onClick={() => setConfirmDelete(true)}
              >
                Excluir visitante
              </Button>
            ) : null}
            <Button variant="outline" disabled={pending > 0} onClick={() => requestClose(false)}>
              Fechar
            </Button>
          </>
        }
      >
        {justCreated ? (
          <p
            ref={createdRef}
            role="status"
            tabIndex={-1}
            className="rounded-md border border-primary/30 bg-primary/10 px-3 py-2 text-sm focus:outline-none"
          >
            {VISITOR_TEXT.created}
          </p>
        ) : null}
        {body}
      </Dialog>
      {visitor === null ? null : (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={VISITOR_TEXT.deleteTitle}
          description={VISITOR_TEXT.deleteDescription(visitor.full_name)}
          confirmLabel="Excluir"
          isDestructive
          onConfirm={async () => {
            await track(() => api.delete(`/api/visitors/${encodeURIComponent(visitor.id)}`));
            onDeleted(visitor.id);
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Etapa e telefone
// ---------------------------------------------------------------------------

type SummaryProps = {
  visitor: VisitorJson;
  stages: readonly StageJson[];
  canMove: boolean;
  track: Track;
  onMoved: (visitor: VisitorJson) => void;
};

function Summary({ visitor, stages, canMove, track, onMoved }: SummaryProps) {
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const archived = visitor.workflow.archived_at !== null;
  const options = stages.some((s) => s.id === visitor.stage_id) ? stages : [...stages, visitor.stage];
  const link = visitor.phone === null ? null : whatsappLink(visitor.phone);

  const move = async (stageId: string) => {
    if (target !== null || stageId === visitor.stage_id) return;
    setTarget(stageId);
    setError(null);
    setNotice(null);
    try {
      const res = await track(() =>
        api.post<{ visitor: VisitorJson }>(`/api/visitors/${encodeURIComponent(visitor.id)}/move`, { stage_id: stageId }),
      );
      onMoved(res.visitor);
      setNotice(`Visitante movido para “${res.visitor.stage.name}”.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTarget(null);
    }
  };

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {canMove && !archived ? (
        <div className="space-y-1.5">
          <SelectField
            label="Etapa"
            name="stage"
            aria-busy={target !== null || undefined}
            error={error}
            value={target ?? visitor.stage_id}
            onChange={(e) => void move(e.target.value)}
          >
            {options.map((stage) => (
              <option key={stage.id} value={stage.id}>
                {stage.name}
              </option>
            ))}
          </SelectField>
          <p role="status" className={cn('text-xs text-primary', notice === null && 'sr-only')}>
            {notice}
          </p>
        </div>
      ) : (
        <InfoItem label="Etapa" hint={archived ? VISITOR_TEXT.archived : undefined}>
          {visitor.stage.name}
        </InfoItem>
      )}
      <InfoItem label="Telefone">
        {visitor.phone === null ? (
          <span className="text-muted-foreground">Sem telefone</span>
        ) : (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="tabular-nums">{formatPhone(visitor.phone)}</span>
            {link === null ? null : (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`WhatsApp de ${visitor.full_name} (abre em outra aba)`}
                className="inline-flex items-center gap-1 rounded-sm font-medium text-green-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <IconMessage className="size-4" />
                WhatsApp
              </a>
            )}
          </span>
        )}
      </InfoItem>
    </div>
  );
}

function InfoItem({ label, hint, children }: { label: string; hint?: string | undefined; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="text-sm font-medium leading-none">{label}</p>
      <div className="break-words text-sm">{children}</div>
      {hint === undefined ? null : <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cadastro: só leitura
// ---------------------------------------------------------------------------

function ReadOnlyData({ visitor }: { visitor: VisitorJson }) {
  const headingId = useId();
  const empty = <span className="text-muted-foreground">Não informado</span>;
  const rows: [string, ReactNode][] = [
    ['E-mail', visitor.email ?? empty],
    ['Endereço', visitor.address ?? empty],
    ['Data da primeira visita', formatCalendarDate(visitor.first_visit_date)],
    ['Origem ou quem convidou', visitor.origin ?? empty],
    ['Responsável', visitor.responsible_name ?? <span className="text-muted-foreground">Sem responsável</span>],
    [
      'Tags',
      visitor.tags.length === 0 ? (
        <span className="text-muted-foreground">Nenhuma</span>
      ) : (
        <span className="flex flex-wrap gap-1">
          {visitor.tags.map((tag) => (
            <TagBadge key={tag.id} tag={tag} />
          ))}
        </span>
      ),
    ],
    ['Observações', visitor.notes === null ? empty : <span className="whitespace-pre-wrap">{visitor.notes}</span>],
  ];
  return (
    <section aria-labelledby={headingId} className="grid gap-3">
      <h3 id={headingId} className="text-sm font-semibold">
        Cadastro
      </h3>
      <p className="text-xs text-muted-foreground">{VISITOR_TEXT.readOnly}</p>
      <dl className="grid gap-3 sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className={cn('min-w-0 space-y-1', (label === 'Endereço' || label === 'Observações') && 'sm:col-span-2')}>
            <dt className="text-sm font-medium leading-none">{label}</dt>
            <dd className="break-words text-sm">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Cadastro: edição
// ---------------------------------------------------------------------------

type EditFormProps = {
  visitor: VisitorJson;
  canChangeResponsible: boolean;
  tagOptions: readonly TagJson[];
  responsibleOptions: readonly UserOption[];
  track: Track;
  onSaved: (visitor: VisitorJson) => void;
};

function EditForm({ visitor, canChangeResponsible, tagOptions, responsibleOptions, track, onSaved }: EditFormProps) {
  const [initial, setInitial] = useState<VisitorFormValues>(() => formValuesOf(visitor));
  const [values, setValues] = useState<VisitorFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const refs = useFieldRefs();
  const headingId = useId();
  useFocusFirstError(errors, refs, FIELD_ORDER);

  const showError = (field: string | null, message: string) => {
    const key = fieldOf(field);
    if (key === null) {
      setErrors({});
      setAlert(message);
    } else {
      setErrors({ [key]: message });
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setAlert(null);
    setNotice(null);
    if (values.first_visit_date === '') {
      setErrors({ first_visit_date: VISITOR_TEXT.dateRequired });
      return;
    }
    const parsed = parseInput(visitorUpdateSchema, {
      full_name: values.full_name,
      phone: values.phone,
      email: values.email,
      address: values.address,
      first_visit_date: values.first_visit_date,
      origin: values.origin,
      notes: values.notes,
      tag_ids: values.tag_ids,
      ...(canChangeResponsible ? { responsible_id: values.responsible_id === '' ? null : values.responsible_id } : {}),
    });
    if (!parsed.ok) {
      showError(parsed.field, parsed.message);
      return;
    }
    setErrors({});
    const patch = visitorPatch(initial, values, parsed.data, canChangeResponsible);
    if (Object.keys(patch).length === 0) {
      setNotice(VISITOR_TEXT.nothingToSave);
      return;
    }
    setSaving(true);
    let saved: VisitorJson;
    try {
      saved = (
        await track(() => api.patch<{ visitor: VisitorJson }>(`/api/visitors/${encodeURIComponent(visitor.id)}`, patch))
      ).visitor;
    } catch (error) {
      setSaving(false);
      if (error instanceof ApiError && error.status === 422) showError(error.field, error.message);
      else showError(null, errorMessage(error));
      return;
    }
    setSaving(false);
    const next = formValuesOf(saved);
    setInitial(next);
    setValues(next);
    setNotice(VISITOR_TEXT.saved);
    onSaved(saved);
  };

  return (
    <section aria-labelledby={headingId} className="grid gap-3">
      <h3 id={headingId} className="text-sm font-semibold">
        Cadastro
      </h3>
      <form noValidate onSubmit={(e) => void submit(e)} className="grid gap-4">
        <FormError message={alert} />
        <VisitorFormFields
          values={values}
          onChange={(patch) => {
            setValues((v) => ({ ...v, ...patch }));
            setNotice(null);
          }}
          errors={errors}
          refs={refs}
          tagOptions={tagOptions}
          responsible={canChangeResponsible ? responsibleOptions : undefined}
          responsibleText={visitor.responsible_name ?? 'Sem responsável'}
        />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
          <p role="status" className={cn('text-sm text-primary sm:mr-auto', notice === null && 'sr-only')}>
            {notice}
          </p>
          <Button type="submit" isLoading={saving}>
            Salvar alterações
          </Button>
        </div>
      </form>
    </section>
  );
}
