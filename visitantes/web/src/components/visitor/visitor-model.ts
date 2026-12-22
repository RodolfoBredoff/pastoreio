// Regras puras do diálogo do visitante: permissões vistas pelo portal, conversão da API para os tipos
// do shared, histórico (`mergeHistory`) e seus textos, datas em America/Sao_Paulo e o corpo do PATCH.
import { SAO_PAULO_TZ } from '@visitantes/shared/dates';
import { mergeHistory, type HistoryItem } from '@visitantes/shared/history';
import { authorize, type Actor, type VisitorAction, type VisitorRef } from '@visitantes/shared/policy';
import type {
  EventOrigin,
  MovementStatus,
  Note,
  NoteChannel,
  StageKind,
  VisitorEvent,
  VisitorEventType,
} from '@visitantes/shared/types';
import { NOTE_CHANNELS, STAGE_KINDS, type VisitorUpdateInput } from '@visitantes/shared/validation';
import { formatPhone } from '../board/format';
import type { EventJson, NoteJson, VisitorDetailJson, VisitorJson } from './types';

// ---------------------------------------------------------------------------
// Permissões (Req. 9.10: o portal esconde o que o perfil não pode; quem decide é a API)
// ---------------------------------------------------------------------------

/** O visitante como a política vê. Ele chegou ao portal, então é da organização de quem vê. */
export function visitorRefOf(visitor: Pick<VisitorJson, 'responsible_id' | 'created_by'>, orgId: string): VisitorRef {
  return { orgId, responsibleId: visitor.responsible_id, createdBy: visitor.created_by };
}

export type VisitorPermissions = Record<'edit' | 'changeResponsible' | 'move' | 'annotate' | 'delete', boolean>;

export function visitorPermissions(me: Actor, visitor: Pick<VisitorJson, 'responsible_id' | 'created_by'>): VisitorPermissions {
  const ref = visitorRefOf(visitor, me.orgId);
  const can = (action: VisitorAction) => authorize(me, action, ref) === 'allow';
  return {
    edit: can('visitor.edit'),
    changeResponsible: can('visitor.changeResponsible'),
    move: can('visitor.move'),
    annotate: can('visitor.annotate'),
    delete: can('visitor.delete'),
  };
}

/** Editar a nota: só o autor (Req. 11.4, 11.7), Gestor incluído. */
export function canEditNote(me: Actor, note: Pick<Note, 'authorId'>): boolean {
  return authorize(me, 'note.edit', { orgId: me.orgId, authorId: note.authorId }) === 'allow';
}

/**
 * Quem escolhe o Responsável ao cadastrar. O Acolhedor não escolhe: a API grava ele mesmo
 * (`resolveResponsible`, Req. 6.7), então o campo nem aparece.
 */
export function choosesResponsibleOnCreate(me: Actor): boolean {
  return me.role === 'gestor';
}

// ---------------------------------------------------------------------------
// API → tipos do shared
// ---------------------------------------------------------------------------

function oneOf<T extends string>(values: readonly T[], value: string | null): T | null {
  return value !== null && (values as readonly string[]).includes(value) ? (value as T) : null;
}

const EVENT_TYPES: readonly VisitorEventType[] = ['created', 'moved', 'edited', 'responsible_changed', 'note_edited'];
const EVENT_ORIGINS: readonly EventOrigin[] = ['manual', 'importacao', 'migracao'];
const MOVEMENT_STATUSES: readonly MovementStatus[] = ['avancou', 'retrocedeu', 'concluiu', 'encerrou'];

const toDate = (iso: string) => new Date(iso);
const toDateOrNull = (iso: string | null) => (iso === null ? null : new Date(iso));

export function toNote(json: NoteJson, visitorId: string): Note {
  return {
    id: json.id,
    visitorId,
    authorId: json.author_id,
    authorName: json.author_name,
    body: json.body,
    isContact: json.is_contact,
    channel: oneOf<NoteChannel>(NOTE_CHANNELS, json.channel),
    createdAt: toDate(json.created_at),
    editedAt: toDateOrNull(json.edited_at),
  };
}

/** Tipo fora da lista (versão nova da API) vira `edited`, que tem o texto mais genérico. */
export function toEvent(json: EventJson, visitorId: string): VisitorEvent {
  return {
    id: json.id,
    visitorId,
    type: oneOf(EVENT_TYPES, json.type) ?? 'edited',
    origin: oneOf(EVENT_ORIGINS, json.origin) ?? 'manual',
    fromStageId: json.from_stage_id,
    toStageId: json.to_stage_id,
    fromStageName: json.from_stage_name,
    toStageName: json.to_stage_name,
    fromPosition: json.from_position,
    toPosition: json.to_position,
    toKind: oneOf<StageKind>(STAGE_KINDS, json.to_kind),
    movementStatus: oneOf(MOVEMENT_STATUSES, json.movement_status),
    fromStageEnteredAt: toDateOrNull(json.from_stage_entered_at),
    fromResponsibleName: json.from_responsible_name,
    toResponsibleName: json.to_responsible_name,
    actorId: json.actor_id,
    actorName: json.actor_name,
    createdAt: toDate(json.created_at),
  };
}

/** Notas e eventos juntos, do mais novo para o mais antigo (Req. 11.6). */
export function historyOf(detail: Pick<VisitorDetailJson, 'visitor' | 'notes' | 'events'>): HistoryItem[] {
  const id = detail.visitor.id;
  return mergeHistory(
    detail.notes.map((n) => toNote(n, id)),
    detail.events.map((e) => toEvent(e, id)),
  );
}

// ---------------------------------------------------------------------------
// Textos
// ---------------------------------------------------------------------------

export const CHANNEL_LABELS: Record<NoteChannel, string> = {
  whatsapp: 'WhatsApp',
  ligacao: 'Ligação',
  presencial: 'Presencial',
  outro: 'Outro',
};

export const MOVEMENT_LABELS: Record<MovementStatus, string> = {
  avancou: 'avançou',
  retrocedeu: 'retrocedeu',
  concluiu: 'concluiu',
  encerrou: 'encerrou',
};

export const ORIGIN_LABELS: Record<EventOrigin, string | null> = {
  manual: null,
  importacao: 'importação de planilha',
  migracao: 'migração da versão anterior',
};

const quoted = (name: string | null) => (name === null ? 'uma etapa removida' : `“${name}”`);

function eventText(event: VisitorEvent): string {
  switch (event.type) {
    case 'created':
      return event.toStageName === null ? 'Cadastrado' : `Cadastrado na etapa ${quoted(event.toStageName)}`;
    case 'moved': {
      const text = `Movido de ${quoted(event.fromStageName)} para ${quoted(event.toStageName)}`;
      return event.movementStatus === null ? text : `${text} · ${MOVEMENT_LABELS[event.movementStatus]}`;
    }
    case 'edited':
      return 'Cadastro editado';
    case 'responsible_changed': {
      const from = event.fromResponsibleName;
      const to = event.toResponsibleName;
      if (from !== null && to !== null) return `Responsável alterado de ${from} para ${to}`;
      if (to !== null) return `Responsável definido: ${to}`;
      if (from !== null) return `Responsável removido (era ${from})`;
      return 'Responsável alterado';
    }
    case 'note_edited':
      return 'Anotação editada';
    default: {
      const unreachable: never = event.type;
      return unreachable;
    }
  }
}

/** Descrição do evento em português, com a origem quando não foi manual (Req. 12.13). */
export function describeEvent(event: VisitorEvent): string {
  const origin = ORIGIN_LABELS[event.origin];
  const text = eventText(event);
  return origin === null ? text : `${text} (${origin})`;
}

/** "Contato realizado · WhatsApp" (Req. 11.2). */
export function contactLabel(channel: NoteChannel | null): string {
  return channel === null ? 'Contato realizado' : `Contato realizado · ${CHANNEL_LABELS[channel]}`;
}

// ---------------------------------------------------------------------------
// Datas
// ---------------------------------------------------------------------------

const DATE_TIME = new Intl.DateTimeFormat('pt-BR', {
  timeZone: SAO_PAULO_TZ,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "dd/mm/aaaa hh:mm" no horário de São Paulo, igual em qualquer fuso do navegador. */
export function formatDateTime(date: Date): string {
  if (Number.isNaN(date.getTime())) return '—';
  const part: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const p of DATE_TIME.formatToParts(date)) part[p.type] = p.value;
  return `${part.day}/${part.month}/${part.year} ${part.hour}:${part.minute}`;
}

/** 'AAAA-MM-DD' → 'dd/mm/aaaa' (data de calendário, sem fuso). */
export function formatCalendarDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match === null ? value : `${match[3]}/${match[2]}/${match[1]}`;
}

/** "editada · dd/mm/aaaa hh:mm" (Req. 11.3, 11.5). */
export function editedLabel(editedAt: Date): string {
  return `editada · ${formatDateTime(editedAt)}`;
}

// ---------------------------------------------------------------------------
// Formulário do cadastro
// ---------------------------------------------------------------------------

/** Campos de texto do formulário, como digitados. `responsible_id` vazio é "Sem responsável". */
export type VisitorFormValues = {
  full_name: string;
  phone: string;
  email: string;
  address: string;
  first_visit_date: string;
  origin: string;
  notes: string;
  responsible_id: string;
  tag_ids: string[];
};

export function emptyFormValues(firstVisitDate: string): VisitorFormValues {
  return {
    full_name: '',
    phone: '',
    email: '',
    address: '',
    first_visit_date: firstVisitDate,
    origin: '',
    notes: '',
    responsible_id: '',
    tag_ids: [],
  };
}

export function formValuesOf(visitor: VisitorJson): VisitorFormValues {
  return {
    full_name: visitor.full_name,
    phone: visitor.phone === null ? '' : formatPhone(visitor.phone),
    email: visitor.email ?? '',
    address: visitor.address ?? '',
    first_visit_date: visitor.first_visit_date,
    origin: visitor.origin ?? '',
    notes: visitor.notes ?? '',
    responsible_id: visitor.responsible_id ?? '',
    tag_ids: visitor.tags.map((t) => t.id),
  };
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const set = new Set(a);
  return set.size === new Set(b).size && b.every((id) => set.has(id));
}

const SCALAR_FIELDS = ['full_name', 'phone', 'email', 'address', 'first_visit_date', 'origin', 'notes'] as const;

export type VisitorPatch = Partial<Record<keyof VisitorUpdateInput, unknown>>;

/**
 * Corpo do `PATCH /api/visitors/:id` só com os campos que a pessoa mexeu (`current` diferente de
 * `initial`, os valores com que o formulário abriu), já no formato do esquema (`input`: telefone só com
 * dígitos, '' virou null). Assim uma edição não desfaz o que outra pessoa salvou nos outros campos.
 * Campo ausente a API mantém. `responsible_id` só entra para quem pode trocar o Responsável.
 * Objeto vazio: nada a salvar.
 */
export function visitorPatch(
  initial: VisitorFormValues,
  current: VisitorFormValues,
  input: VisitorUpdateInput,
  canChangeResponsible: boolean,
): VisitorPatch {
  const patch: VisitorPatch = {};
  for (const key of SCALAR_FIELDS) {
    if (current[key] !== initial[key] && input[key] !== undefined) patch[key] = input[key];
  }
  if (canChangeResponsible && current.responsible_id !== initial.responsible_id) {
    patch.responsible_id = input.responsible_id ?? null;
  }
  if (!sameSet(current.tag_ids, initial.tag_ids)) patch.tag_ids = input.tag_ids ?? current.tag_ids;
  return patch;
}
