// Histórico do visitante: anotações e eventos juntos, do mais novo para o mais antigo (`mergeHistory`,
// Req. 11.6), e o formulário de nova anotação (Req. 11.1, 11.2).
//
// - Evento: o que aconteceu em português (`describeEvent`), quem fez e quando (America/Sao_Paulo).
// - Anotação: autor, data, "editada · data" quando foi editada (Req. 11.3, 11.5), selo
//   "Contato realizado · canal" e o texto. "Editar" só nas notas do próprio usuário (`note.edit`,
//   Req. 11.4, 11.7); a edição troca o texto e a marcação de contato no lugar.
// - "Contato realizado" pede o canal (Req. 11.2): sem ele, o erro aparece embaixo do seletor antes de
//   qualquer envio (`noteCreateSchema`/`noteUpdateSchema` do shared, as mesmas regras da API).
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { HistoryItem } from '@visitantes/shared/history';
import type { Actor } from '@visitantes/shared/policy';
import type { Note, NoteChannel, VisitorEvent } from '@visitantes/shared/types';
import { NOTE_CHANNELS, noteCreateSchema, noteUpdateSchema, parseInput } from '@visitantes/shared/validation';
import { api, ApiError, errorMessage } from '../../api-client';
import { cn } from '../../lib/cn';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { FormError, SelectField } from '../users/form-parts';
import { TextAreaField } from './fields';
import type { NoteJson } from './types';
import { canEditNote, CHANNEL_LABELS, contactLabel, describeEvent, editedLabel, formatDateTime } from './visitor-model';

export type Track = <T>(fn: () => Promise<T>) => Promise<T>;

export type HistoryPanelProps = {
  me: Actor;
  visitorId: string;
  items: readonly HistoryItem[];
  canAnnotate: boolean;
  /** Marca a gravação em andamento (o diálogo não fecha enquanto ela roda). */
  track: Track;
  onNoteCreated: (note: NoteJson) => void;
  onNoteUpdated: (note: NoteJson) => void;
};

export function HistoryPanel({ me, visitorId, items, canAnnotate, track, onNoteCreated, onNoteUpdated }: HistoryPanelProps) {
  const headingId = useId();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const createNote = async (input: NoteInput) => {
    const { note } = await track(() =>
      api.post<{ note: NoteJson }>(`/api/visitors/${encodeURIComponent(visitorId)}/notes`, input),
    );
    onNoteCreated(note);
    setNotice('Anotação adicionada.');
  };

  const updateNote = async (id: string, input: NoteInput) => {
    const { note } = await track(() => api.patch<{ note: NoteJson }>(`/api/notes/${encodeURIComponent(id)}`, input));
    onNoteUpdated(note);
    setEditingId(null);
    setNotice('Anotação salva.');
  };

  return (
    <section aria-labelledby={headingId} className="grid min-w-0 content-start gap-4">
      <h3 id={headingId} className="text-sm font-semibold">
        Histórico
      </h3>
      {canAnnotate ? (
        <NoteForm
          mode="create"
          label="Nova anotação"
          submitLabel="Adicionar anotação"
          initial={EMPTY_NOTE}
          onSubmit={createNote}
          onEdit={() => setNotice(null)}
        />
      ) : null}
      <p role="status" className={cn('text-sm text-primary', notice === null && 'sr-only')}>
        {notice}
      </p>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhum registro ainda.</p>
      ) : (
        <ol aria-labelledby={headingId} className="grid gap-3">
          {items.map((item) =>
            item.kind === 'note' ? (
              <NoteItem
                key={`n-${item.id}`}
                note={item.note}
                canEdit={canEditNote(me, item.note)}
                editing={editingId === item.id}
                onStartEdit={() => {
                  setNotice(null);
                  setEditingId(item.id);
                }}
                onCancelEdit={() => setEditingId(null)}
                onSave={(input) => updateNote(item.id, input)}
              />
            ) : (
              <EventItem key={`e-${item.id}`} event={item.event} />
            ),
          )}
        </ol>
      )}
    </section>
  );
}

function When({ date, children }: { date: Date; children?: string }) {
  const valid = !Number.isNaN(date.getTime());
  return <time dateTime={valid ? date.toISOString() : undefined}>{children ?? formatDateTime(date)}</time>;
}

function EventItem({ event }: { event: VisitorEvent }) {
  return (
    <li className="flex gap-3 px-1">
      <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-muted-foreground/50" />
      <div className="min-w-0 space-y-0.5">
        <p className="break-words text-sm">{describeEvent(event)}</p>
        <p className="text-xs text-muted-foreground">
          {event.actorName === null ? null : `${event.actorName} · `}
          <When date={event.createdAt} />
        </p>
      </div>
    </li>
  );
}

type NoteItemProps = {
  note: Note;
  canEdit: boolean;
  editing: boolean;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSave: (input: NoteInput) => Promise<void>;
};

function NoteItem({ note, canEdit, editing, onStartEdit, onCancelEdit, onSave }: NoteItemProps) {
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const when = formatDateTime(note.createdAt);

  // Ao sair da edição (salvar ou cancelar), o foco volta para "Editar", que reaparece.
  useEffect(() => {
    if (wasEditing.current && !editing) editRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  return (
    <li className="rounded-md border bg-card p-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          <span className="sr-only">Anotação de </span>
          {note.authorName}
        </span>
        <span aria-hidden="true">·</span>
        <When date={note.createdAt} />
        {note.editedAt === null ? null : (
          <>
            <span aria-hidden="true">·</span>
            <span>
              <When date={note.editedAt}>{editedLabel(note.editedAt)}</When>
            </span>
          </>
        )}
      </div>
      {editing ? (
        <div className="mt-3">
          <NoteForm
            mode="edit"
            label="Texto da anotação"
            submitLabel="Salvar anotação"
            initial={{ body: note.body, isContact: note.isContact, channel: note.channel ?? '' }}
            onSubmit={onSave}
            onCancel={onCancelEdit}
          />
        </div>
      ) : (
        <>
          {note.isContact ? (
            <Badge variant="secondary" className="mt-2">
              {contactLabel(note.channel)}
            </Badge>
          ) : null}
          <p className="mt-2 whitespace-pre-wrap break-words text-sm">{note.body}</p>
          {canEdit ? (
            <div className="mt-2">
              <Button ref={editRef} variant="ghost" size="sm" aria-label={`Editar anotação de ${when}`} onClick={onStartEdit}>
                Editar
              </Button>
            </div>
          ) : null}
        </>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Formulário de anotação (nova ou edição)
// ---------------------------------------------------------------------------

export type NoteInput = { body: string; is_contact: boolean; channel: NoteChannel | null };

type NoteFormValue = { body: string; isContact: boolean; channel: NoteChannel | '' };

const EMPTY_NOTE: NoteFormValue = { body: '', isContact: false, channel: '' };

type NoteFormProps = {
  mode: 'create' | 'edit';
  label: string;
  submitLabel: string;
  initial: NoteFormValue;
  /** Rejeita com `ApiError` para o formulário mostrar o erro. */
  onSubmit: (input: NoteInput) => Promise<void>;
  onCancel?: () => void;
  /** Chamado ao digitar (para limpar avisos antigos). */
  onEdit?: () => void;
};

function isChannel(value: string): value is NoteChannel {
  return (NOTE_CHANNELS as readonly string[]).includes(value);
}

function NoteForm({ mode, label, submitLabel, initial, onSubmit, onCancel, onEdit }: NoteFormProps) {
  const checkboxId = useId();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const channelRef = useRef<HTMLSelectElement>(null);
  const [value, setValue] = useState<NoteFormValue>(initial);
  const [errors, setErrors] = useState<{ body?: string; channel?: string }>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (errors.body !== undefined) bodyRef.current?.focus();
    else if (errors.channel !== undefined) channelRef.current?.focus();
  }, [errors]);

  const change = (patch: Partial<NoteFormValue>) => {
    setValue((v) => ({ ...v, ...patch }));
    onEdit?.();
  };

  const showError = (field: string | null, message: string) => {
    if (field === 'body' || field === 'channel') {
      setAlert(null);
      setErrors({ [field]: message });
    } else {
      setErrors({});
      setAlert(message);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setAlert(null);
    const raw = { body: value.body, is_contact: value.isContact, channel: value.isContact && value.channel !== '' ? value.channel : null };
    const parsed = mode === 'create' ? parseInput(noteCreateSchema, raw) : parseInput(noteUpdateSchema, raw);
    if (!parsed.ok) {
      showError(parsed.field, parsed.message);
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      await onSubmit({
        body: parsed.data.body ?? value.body,
        is_contact: parsed.data.is_contact ?? value.isContact,
        channel: parsed.data.channel ?? null,
      });
    } catch (error) {
      setSaving(false);
      if (error instanceof ApiError && error.status === 422) showError(error.field, error.message);
      else showError(null, errorMessage(error));
      return;
    }
    setSaving(false);
    if (mode === 'create') setValue(EMPTY_NOTE);
  };

  return (
    <form noValidate onSubmit={(e) => void submit(e)} className="grid gap-3">
      <TextAreaField
        ref={bodyRef}
        label={label}
        name="body"
        error={errors.body}
        value={value.body}
        onChange={(e) => change({ body: e.target.value })}
      />
      <div className="grid gap-3">
        <div className="flex items-center gap-2">
          <input
            id={checkboxId}
            type="checkbox"
            className="size-4 accent-primary"
            checked={value.isContact}
            onChange={(e) => {
              change({ isContact: e.target.checked });
              if (!e.target.checked) setErrors((er) => ({ ...er, channel: undefined }));
            }}
          />
          <label htmlFor={checkboxId} className="text-sm font-medium">
            Contato realizado
          </label>
        </div>
        {value.isContact ? (
          <SelectField
            ref={channelRef}
            label="Canal do contato"
            name="channel"
            error={errors.channel}
            value={value.channel}
            onChange={(e) => {
              const next = e.target.value;
              change({ channel: isChannel(next) ? next : '' });
            }}
          >
            <option value="">Escolha o canal</option>
            {NOTE_CHANNELS.map((channel) => (
              <option key={channel} value={channel}>
                {CHANNEL_LABELS[channel]}
              </option>
            ))}
          </SelectField>
        ) : null}
      </div>
      <FormError message={alert} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onCancel === undefined ? null : (
          <Button variant="outline" size="sm" disabled={saving} onClick={onCancel}>
            Cancelar
          </Button>
        )}
        <Button type="submit" size="sm" isLoading={saving}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
