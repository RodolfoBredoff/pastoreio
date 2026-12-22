// Formatos JSON da API usados pelo diálogo do visitante (design, "Endpoints"; api/src/routes/visitors.ts,
// move.ts e notes.ts). O portal confia no contrato da API: os tipos só documentam o que chega.
import type { CardJson, StageJson } from '../board/types';

/**
 * Visitante completo (`POST /api/workflows/:id/visitors`, `GET/PATCH /api/visitors/:id` e
 * `POST /api/visitors/:id/move`): os campos do card e o resto do cadastro.
 */
export type VisitorJson = CardJson & {
  workflow: { id: string; name: string; archived_at: string | null };
  stage: StageJson;
  email: string | null;
  address: string | null;
  /** 'AAAA-MM-DD' */
  first_visit_date: string;
  origin: string | null;
  notes: string | null;
  /** `null` quando o criador foi removido ou o visitante veio da migração sem criador. */
  created_by: string | null;
  created_by_name: string | null;
  /** ISO 8601. */
  created_at: string;
  updated_at: string;
};

/** Anotação (`NoteJson`). `channel` é um dos `NOTE_CHANNELS` do shared ou `null`. */
export type NoteJson = {
  id: string;
  /** `null` quando o autor foi removido: ninguém edita (Req. 11.4). */
  author_id: string | null;
  author_name: string;
  body: string;
  is_contact: boolean;
  channel: string | null;
  created_at: string;
  edited_at: string | null;
};

/** Evento do histórico (`EventJson`): as colunas de `visitor_events`. */
export type EventJson = {
  id: string;
  type: string;
  origin: string;
  from_stage_id: string | null;
  to_stage_id: string | null;
  from_stage_name: string | null;
  to_stage_name: string | null;
  from_position: number | null;
  to_position: number | null;
  to_kind: string | null;
  movement_status: string | null;
  from_stage_entered_at: string | null;
  from_responsible_name: string | null;
  to_responsible_name: string | null;
  actor_id: string | null;
  actor_name: string | null;
  created_at: string;
};

/** `GET /api/visitors/:id`: notas e eventos do mais novo para o mais antigo. */
export type VisitorDetailJson = { visitor: VisitorJson; notes: NoteJson[]; events: EventJson[] };
