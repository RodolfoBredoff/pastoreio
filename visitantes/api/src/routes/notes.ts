// Anotações do visitante (design, "Endpoints", "Matriz de permissões" e "Data Models";
// Req. 11.1–11.4, 11.6, 9.3, 9.5).
//
// Rotas e respostas (`NoteJson` de routes/visitors.ts: id, author_id, author_name, body, is_contact,
// channel, created_at, edited_at):
// - `POST /api/visitors/:id/notes` `noteCreateSchema` → 201 `{ note }`. Grava `author_id` (o ator),
//   `author_name` (o nome atual dele, da sessão), `created_at = now` e `edited_at = null`
//   (Req. 11.1). Contato realizado exige canal (422 "Escolha o canal do contato", `field: channel`);
//   nota que não é contato grava `channel = null`, mesmo se o corpo mandar um canal (Req. 11.2).
// - `PATCH /api/notes/:id` `noteUpdateSchema` → 200 `{ note }`. Campo ausente mantém o valor:
//   `body` troca o texto; `is_contact` troca a marcação, e o canal anda junto com ela (`channel` sem
//   `is_contact` dá 422). Grava `edited_at = now` e mantém `created_at` (Req. 11.3).
//
// Permissão (`authorize` do `shared/policy.ts`), sempre depois de carregar da organização:
// - POST: id malformado, visitante inexistente, de outra organização ou não publicado → 404;
//   `visitor.annotate`: Gestor anota em qualquer visitante da organização; Acolhedor só nos de que é
//   o Responsável, senão 404 (Req. 9.3, 9.5). Depois o corpo (422).
// - PATCH, nesta ordem:
//   1. nota inexistente, de outra organização ou id malformado → 404 (Req. 2.4);
//   2. o visitante da nota precisa existir (publicado) e passar em `visitor.read` para o ator, senão
//      404. A matriz de `note.edit` só olha a autoria, então um Acolhedor que deixou de ser o
//      Responsável continuaria editando notas de um visitante que ele nem enxerga mais. Aqui ele
//      recebe 404, como em toda ação sobre esse visitante (Req. 9.5). Hoje `visitor.annotate` dá a
//      mesma decisão que `visitor.read`;
//   3. `note.edit`: só o autor; qualquer outro usuário, Gestor incluído, recebe 403 (Req. 11.4).
//      Nota com `author_id` NULL (autor removido ou migrado sem usuário) não tem autor que coincida
//      com um ator: ninguém edita. O usuário removido mantém o id antigo em `author_id` (design,
//      "Snapshots de nome"), mas não entra mais no sistema;
//   4. o corpo (422).
//
// Histórico:
// - criar uma nota não grava `visitor_events`: a nota já é um item do histórico, e o CHECK de
//   `visitor_events.type` não tem tipo para criação de nota;
// - editar grava um evento `note_edited` com `origin = 'manual'`, `actor_id`, `actor_name` e
//   `created_at = now` (o mesmo instante de `edited_at`). O DDL não tem coluna para o id da nota,
//   então o evento registra só quem editou e quando, como o `edited` do visitante;
// - uma edição que não muda nada (mesmo texto, marcação e canal) não grava a nota nem o evento e
//   responde 200 com a nota como está (`edited_at` não muda), como o PATCH do visitante;
// - o detalhe (`GET /api/visitors/:id`) devolve as notas por `created_at`, então uma nota editada
//   fica no lugar original do histórico (Req. 11.6, `mergeHistory`).
//
// Concorrência no DSQL: as duas rotas leem o visitante com `findVisitorRecord(..., { forKeyShare:
// true })` na transação que grava, porque nenhuma delas altera a linha do visitante. A exclusão do
// visitante apaga essa linha na última transação, e a que confirmar por último recebe 40001: a
// anotação repete e dá 404, ou a exclusão repete e apaga a nota nova (repos/visitors.ts).
//
// Workflow arquivado: as anotações continuam permitidas. Nenhum requisito bloqueia, e o histórico de
// visitantes de um workflow arquivado continua legível.
import { authorize } from '@visitantes/shared/policy';
import { noteCreateSchema, noteUpdateSchema, type NoteUpdateInput } from '@visitantes/shared/validation';
import { getDb } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { assertAllowed, httpError, parseOrThrow } from '../errors.ts';
import { json } from '../http.ts';
import { findNoteRecord, insertNote, updateNoteContent, type NoteContent, type StoredNote } from '../repos/notes.ts';
import { findVisitorRecord, insertVisitorEvent } from '../repos/visitors.ts';
import type { RouteHandler } from '../router.ts';
import { noteJson, visitorRef } from './visitors.ts';
import { pathId, sessionOf } from './workflows.ts';

/** Conteúdo da nota depois do PATCH: campo ausente mantém o valor; o canal anda com `is_contact`. */
export function mergeNoteContent(current: NoteContent, input: NoteUpdateInput): NoteContent {
  if (input.is_contact === undefined) {
    return { body: input.body ?? current.body, isContact: current.isContact, channel: current.channel };
  }
  return { body: input.body ?? current.body, isContact: input.is_contact, channel: input.channel ?? null };
}

/** `true` se o texto, a marcação de contato ou o canal mudou. */
export function noteContentChanged(current: NoteContent, next: NoteContent): boolean {
  return current.body !== next.body || current.isContact !== next.isContact || current.channel !== next.channel;
}

/** `POST /api/visitors/:id/notes` (Gestor e Acolhedor Responsável). */
export const createNoteRoute: RouteHandler = async (ctx) => {
  const session = sessionOf(ctx);
  const { actor } = session;
  const target = { orgId: actor.orgId, visitorId: pathId(ctx, 'id') };
  const now = new Date(ctx.now);

  const note = await withTx(getDb(), async (tx) => {
    const visitor = await findVisitorRecord(tx, target, { forKeyShare: true });
    if (visitor === null) throw httpError.notFound();
    assertAllowed(authorize(actor, 'visitor.annotate', visitorRef(visitor)));
    const input = parseOrThrow(noteCreateSchema, ctx.body);
    return insertNote(tx, {
      ...target,
      authorId: actor.userId,
      authorName: session.userName,
      body: input.body,
      isContact: input.is_contact,
      channel: input.channel,
      now,
    });
  });
  return json(201, { note: noteJson(note) });
};

/** `PATCH /api/notes/:id` (só o autor, que ainda enxerga o visitante). */
export const updateNoteRoute: RouteHandler = async (ctx) => {
  const session = sessionOf(ctx);
  const { actor } = session;
  const target = { orgId: actor.orgId, noteId: pathId(ctx, 'id') };
  const now = new Date(ctx.now);

  const note = await withTx(getDb(), async (tx): Promise<StoredNote> => {
    const current = await findNoteRecord(tx, target);
    if (current === null) throw httpError.notFound();
    const visitorTarget = { orgId: actor.orgId, visitorId: current.visitorId };
    const visitor = await findVisitorRecord(tx, visitorTarget, { forKeyShare: true });
    if (visitor === null) throw httpError.notFound();
    assertAllowed(authorize(actor, 'visitor.read', visitorRef(visitor)));
    assertAllowed(authorize(actor, 'note.edit', { orgId: current.organizationId, authorId: current.authorId }));
    const input = parseOrThrow(noteUpdateSchema, ctx.body);

    const next = mergeNoteContent(current, input);
    if (!noteContentChanged(current, next)) return current;
    const updated = await updateNoteContent(tx, { ...target, ...next, now });
    if (updated === null) throw new Error('notes: nota sumiu dentro da transação');
    await insertVisitorEvent(tx, {
      ...visitorTarget,
      type: 'note_edited',
      origin: 'manual',
      actorId: actor.userId,
      actorName: session.userName,
      now,
    });
    return updated;
  });
  return json(200, { note: noteJson(note) });
};
