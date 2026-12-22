// SQL de `notes` usado pelas anotações (tarefa 11.3; Req. 11.1–11.4).
//
// Toda leitura e escrita filtra `organization_id` (Req. 2.3): nota de outra organização volta `null`,
// como inexistente. A lista de notas do detalhe do visitante (`listVisitorNotes`) e a exclusão em
// lotes ficam em repos/visitors.ts.
//
// Concorrência no DSQL: quem chama lê o visitante com `findVisitorRecord(..., { forKeyShare: true })`
// na mesma transação (routes/notes.ts). Assim, gravar ou editar uma nota conflita (40001) com a
// exclusão do visitante, e nenhuma nota ou evento fica órfão. Duas edições da mesma nota alteram a
// mesma linha e também conflitam; o `withTx` repete a segunda com o estado novo.
import type { NoteChannel } from '@visitantes/shared/types';
import type { SqlClient } from '../db/client.ts';
import { toEpochMs } from './convert.ts';
import type { NoteRecord } from './visitors.ts';

export type NoteTarget = { orgId: string; noteId: string };

/** Nota com a organização e o visitante, para conferir a permissão antes de editar. */
export type StoredNote = NoteRecord & { organizationId: string; visitorId: string };

/** Conteúdo que a criação grava e a edição pode mudar. */
export type NoteContent = { body: string; isContact: boolean; channel: NoteChannel | null };

const NOTE_COLUMNS = 'id, organization_id, visitor_id, author_id, author_name, body, is_contact, channel, created_at, edited_at';

type NoteRow = {
  id: string;
  organization_id: string;
  visitor_id: string;
  author_id: string | null;
  author_name: string;
  body: string;
  is_contact: boolean;
  channel: NoteChannel | null;
  created_at: unknown;
  edited_at: unknown;
};

function toDate(value: unknown, what: string): Date {
  const ms = toEpochMs(value);
  if (ms === null) throw new Error(`notes: ${what} inválido no banco`);
  return new Date(ms);
}

function toStoredNote(row: NoteRow): StoredNote {
  return {
    id: row.id,
    organizationId: row.organization_id,
    visitorId: row.visitor_id,
    authorId: row.author_id,
    authorName: row.author_name,
    body: row.body,
    isContact: row.is_contact === true,
    channel: row.channel,
    createdAt: toDate(row.created_at, 'created_at'),
    editedAt: row.edited_at == null ? null : toDate(row.edited_at, 'edited_at'),
  };
}

function single(rows: NoteRow[], what: string): StoredNote {
  const row = rows[0];
  if (row === undefined) throw new Error(`notes: ${what} não devolveu linha`);
  return toStoredNote(row);
}

/**
 * Grava a nota com `created_at = now` e `edited_at` NULL. `authorName` é o nome do autor neste
 * momento (design, "Snapshots de nome"). O visitante deve ter sido lido com `FOR KEY SHARE` na
 * mesma transação (ver o cabeçalho).
 */
export async function insertNote(
  sql: SqlClient,
  input: NoteContent & { orgId: string; visitorId: string; authorId: string; authorName: string; now: Date },
): Promise<StoredNote> {
  const { rows } = await sql.query<NoteRow>(
    `INSERT INTO notes (organization_id, visitor_id, author_id, author_name, body, is_contact, channel, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${NOTE_COLUMNS}`,
    [input.orgId, input.visitorId, input.authorId, input.authorName, input.body, input.isContact, input.channel, input.now],
  );
  return single(rows, 'INSERT');
}

/** Nota da organização, ou `null` (inexistente ou de outra organização). */
export async function findNoteRecord(sql: SqlClient, target: NoteTarget): Promise<StoredNote | null> {
  const { rows } = await sql.query<NoteRow>(`SELECT ${NOTE_COLUMNS} FROM notes WHERE id = $1 AND organization_id = $2`, [
    target.noteId,
    target.orgId,
  ]);
  const row = rows[0];
  return row === undefined ? null : toStoredNote(row);
}

/**
 * Troca o conteúdo da nota e marca `edited_at = now`. `created_at` e o autor não mudam (Req. 11.3).
 * `null` se a nota não existe mais na organização.
 */
export async function updateNoteContent(
  sql: SqlClient,
  input: NoteTarget & NoteContent & { now: Date },
): Promise<StoredNote | null> {
  const { rows } = await sql.query<NoteRow>(
    `UPDATE notes SET body = $3, is_contact = $4, channel = $5, edited_at = $6
      WHERE id = $1 AND organization_id = $2
      RETURNING ${NOTE_COLUMNS}`,
    [input.noteId, input.orgId, input.body, input.isContact, input.channel, input.now],
  );
  const row = rows[0];
  return row === undefined ? null : toStoredNote(row);
}
