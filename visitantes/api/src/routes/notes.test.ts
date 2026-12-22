// Anotações pelo handler da Lambda, contra o PGlite com as migrations reais
// (Req. 11.1–11.4, 11.6, 9.3, 9.5, 2.4).
import { describe, expect, it } from 'vitest';
import { call, useApi } from '../test/call.ts';
import { createEvent, createNote, createSession, createVisitor, seedOrg, type TestSession } from '../test/factories.ts';
import { mergeNoteContent, noteContentChanged } from './notes.ts';
import type { EventJson, NoteJson } from './visitors.ts';

const t = useApi();

const NOT_FOUND = { error: 'Não encontrado' };
const FORBIDDEN = { error: 'Você não tem permissão para executar esta ação.' };
const DAY = 86_400_000;

type NoteBody = { note: NoteJson };

async function seed() {
  const a = await seedOrg(t().admin);
  const gestorSession = await createSession(t().admin, a.gestor);
  const acolhedorSession = await createSession(t().admin, a.acolhedor);
  return { ...a, gestorSession, acolhedorSession };
}

const withNow = (now?: number) => (now === undefined ? {} : { deps: { now: () => now } });
const postNote = (session: TestSession, visitorId: string, body: unknown, now?: number) =>
  call<NoteBody>('POST', `/api/visitors/${visitorId}/notes`, { session, body, ...withNow(now) });
const patchNote = (session: TestSession, noteId: string, body: unknown, now?: number) =>
  call<NoteBody>('PATCH', `/api/notes/${noteId}`, { session, body, ...withNow(now) });

type NoteRow = {
  author_id: string | null;
  author_name: string;
  body: string;
  is_contact: boolean;
  channel: string | null;
  created_at: Date;
  edited_at: Date | null;
};

async function noteRow(id: string): Promise<NoteRow | undefined> {
  const { rows } = await t().admin.query<NoteRow>(
    'SELECT author_id, author_name, body, is_contact, channel, created_at, edited_at FROM notes WHERE id = $1',
    [id],
  );
  return rows[0];
}

async function eventsOf(visitorId: string) {
  const { rows } = await t().admin.query<{ type: string; origin: string; actor_id: string | null; actor_name: string | null; created_at: Date }>(
    'SELECT type, origin, actor_id, actor_name, created_at FROM visitor_events WHERE visitor_id = $1 ORDER BY created_at',
    [visitorId],
  );
  return rows;
}

describe('POST /api/visitors/:id/notes', () => {
  it('Gestor grava um contato com canal: autor, nome atual e data; sem evento', async () => {
    const a = await seed();
    const now = Date.now();
    const res = await postNote(a.gestorSession, a.visitor.id, { body: '  Liguei e conversamos  ', is_contact: true, channel: 'ligacao' }, now);
    expect(res.status).toBe(201);
    expect(res.json.note).toEqual({
      id: expect.any(String),
      author_id: a.gestor.id,
      author_name: a.gestor.name,
      body: 'Liguei e conversamos',
      is_contact: true,
      channel: 'ligacao',
      created_at: new Date(now).toISOString(),
      edited_at: null,
    });
    expect(await noteRow(res.json.note.id)).toEqual({
      author_id: a.gestor.id,
      author_name: a.gestor.name,
      body: 'Liguei e conversamos',
      is_contact: true,
      channel: 'ligacao',
      created_at: new Date(now),
      edited_at: null,
    });
    expect(await eventsOf(a.visitor.id)).toEqual([]);
  });

  it('contato sem canal dá 422 e não grava', async () => {
    const a = await seed();
    const res = await postNote(a.gestorSession, a.visitor.id, { body: 'Mandei mensagem', is_contact: true });
    expect(res.status).toBe(422);
    expect(res.json).toEqual({ error: 'Escolha o canal do contato', field: 'channel' });
    const { rows } = await t().admin.query('SELECT 1 FROM notes WHERE visitor_id = $1', [a.visitor.id]);
    expect(rows).toEqual([]);
  });

  it('nota que não é contato grava o canal como null', async () => {
    const a = await seed();
    const res = await postNote(a.gestorSession, a.visitor.id, { body: 'Veio ao culto', is_contact: false, channel: 'whatsapp' });
    expect(res.status).toBe(201);
    expect(res.json.note).toMatchObject({ is_contact: false, channel: null });
    expect(await noteRow(res.json.note.id)).toMatchObject({ is_contact: false, channel: null });
  });

  it('Acolhedor Responsável anota no próprio visitante', async () => {
    const a = await seed();
    const res = await postNote(a.acolhedorSession, a.visitor.id, { body: 'Visitei', is_contact: true, channel: 'presencial' });
    expect(res.status).toBe(201);
    expect(res.json.note).toMatchObject({ author_id: a.acolhedor.id, author_name: a.acolhedor.name, channel: 'presencial' });
  });

  it('404 para Acolhedor que não é o Responsável, visitante sem Responsável, outra organização e id malformado', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const deOutro = await createVisitor(t().admin, { workflow: a.workflow, responsible: a.gestor });
    const semResponsavel = await createVisitor(t().admin, { workflow: a.workflow, createdBy: a.acolhedor });
    const cases: [TestSession, string][] = [
      [a.acolhedorSession, deOutro.id],
      [a.acolhedorSession, semResponsavel.id],
      [a.gestorSession, outra.visitor.id],
      [a.acolhedorSession, outra.visitor.id],
      [a.gestorSession, 'nao-e-uuid'],
    ];
    for (const [session, id] of cases) {
      const res = await postNote(session, id, { body: 'Oi' });
      expect(res.status, id).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    const { rows } = await t().admin.query('SELECT 1 FROM notes');
    expect(rows).toEqual([]);
  });
});

describe('PATCH /api/notes/:id', () => {
  it('o autor edita: novo conteúdo, edited_at marcado, created_at mantido e evento note_edited', async () => {
    const a = await seed();
    const now = Date.now();
    const createdAt = new Date(now - 2 * DAY);
    const id = await createNote(t().admin, { visitor: a.visitor, author: a.acolhedor, body: 'Liguei', createdAt });

    const res = await patchNote(a.acolhedorSession, id, { body: 'Liguei e ele vem domingo', is_contact: true, channel: 'whatsapp' }, now);
    expect(res.status).toBe(200);
    expect(res.json.note).toEqual({
      id,
      author_id: a.acolhedor.id,
      author_name: a.acolhedor.name,
      body: 'Liguei e ele vem domingo',
      is_contact: true,
      channel: 'whatsapp',
      created_at: createdAt.toISOString(),
      edited_at: new Date(now).toISOString(),
    });
    expect(await noteRow(id)).toMatchObject({ created_at: createdAt, edited_at: new Date(now), is_contact: true, channel: 'whatsapp' });
    expect(await eventsOf(a.visitor.id)).toEqual([
      { type: 'note_edited', origin: 'manual', actor_id: a.acolhedor.id, actor_name: a.acolhedor.name, created_at: new Date(now) },
    ]);

    // Tirar a marcação de contato limpa o canal; só o texto mantém a marcação
    const unmark = await patchNote(a.acolhedorSession, id, { is_contact: false }, now + 1_000);
    expect(unmark.json.note).toMatchObject({ is_contact: false, channel: null, body: 'Liguei e ele vem domingo' });
    const text = await patchNote(a.acolhedorSession, id, { body: 'Texto novo' }, now + 2_000);
    expect(text.json.note).toMatchObject({ is_contact: false, channel: null, body: 'Texto novo', created_at: createdAt.toISOString() });
  });

  it('edição sem mudança não grava a nota nem o evento', async () => {
    const a = await seed();
    const id = await createNote(t().admin, { visitor: a.visitor, author: a.gestor, body: 'Igual', isContact: true, channel: 'outro' });
    const res = await patchNote(a.gestorSession, id, { body: 'Igual', is_contact: true, channel: 'outro' });
    expect(res.status).toBe(200);
    expect(res.json.note).toMatchObject({ body: 'Igual', edited_at: null });
    expect(await noteRow(id)).toMatchObject({ edited_at: null });
    expect(await eventsOf(a.visitor.id)).toEqual([]);
  });

  it('403 para quem não é o autor, Gestor incluído, e para nota de autor removido', async () => {
    const a = await seed();
    const doAcolhedor = await createNote(t().admin, { visitor: a.visitor, author: a.acolhedor, body: 'Original' });
    const semAutor = await createNote(t().admin, { visitor: a.visitor, author: null, authorName: 'Ex-acolhedor', body: 'Antiga' });
    const cases: [TestSession, string][] = [
      [a.gestorSession, doAcolhedor],
      [a.gestorSession, semAutor],
      [a.acolhedorSession, semAutor],
    ];
    for (const [session, id] of cases) {
      const res = await patchNote(session, id, { body: 'Alterado' });
      expect(res.status, id).toBe(403);
      expect(res.json).toEqual(FORBIDDEN);
    }
    expect(await noteRow(doAcolhedor)).toMatchObject({ body: 'Original', edited_at: null });
    expect(await noteRow(semAutor)).toMatchObject({ body: 'Antiga', edited_at: null });
    expect(await eventsOf(a.visitor.id)).toEqual([]);
  });

  it('404 para o autor Acolhedor que deixou de ser o Responsável, nota de outra organização e id malformado', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const id = await createNote(t().admin, { visitor: a.visitor, author: a.acolhedor, body: 'Minha nota' });
    const deOutraOrg = await createNote(t().admin, { visitor: outra.visitor, author: outra.gestor });
    await t().admin.query('UPDATE visitors SET responsible_id = $1 WHERE id = $2', [a.gestor.id, a.visitor.id]);

    const cases: [TestSession, string][] = [
      [a.acolhedorSession, id],
      [a.gestorSession, deOutraOrg],
      [a.gestorSession, 'nao-e-uuid'],
    ];
    for (const [session, noteId] of cases) {
      const res = await patchNote(session, noteId, { body: 'Alterado' });
      expect(res.status, noteId).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    expect(await noteRow(id)).toMatchObject({ body: 'Minha nota', edited_at: null });
  });

  it('o autor recebe 422 com canal sem is_contact e com texto vazio', async () => {
    const a = await seed();
    const id = await createNote(t().admin, { visitor: a.visitor, author: a.gestor });
    const semMarcacao = await patchNote(a.gestorSession, id, { channel: 'whatsapp' });
    expect(semMarcacao.status).toBe(422);
    expect(semMarcacao.json).toEqual({ error: 'Informe se a anotação é um contato realizado', field: 'is_contact' });
    const vazio = await patchNote(a.gestorSession, id, { body: '   ' });
    expect(vazio.status).toBe(422);
    expect(vazio.json).toMatchObject({ field: 'body' });
  });

  it('o detalhe do visitante mantém as notas pela data de criação depois da edição', async () => {
    const a = await seed();
    const now = Date.now();
    const old = await createNote(t().admin, { visitor: a.visitor, author: a.acolhedor, createdAt: new Date(now - 3 * DAY) });
    const recent = await createNote(t().admin, { visitor: a.visitor, author: a.gestor, createdAt: new Date(now - DAY) });
    const edited = await createEvent(t().admin, { visitor: a.visitor, actor: a.gestor, createdAt: new Date(now - 2 * DAY) });

    expect((await patchNote(a.acolhedorSession, old, { body: 'Corrigida' }, now)).status).toBe(200);

    const res = await call<{ notes: NoteJson[]; events: EventJson[] }>('GET', `/api/visitors/${a.visitor.id}`, {
      session: a.gestorSession,
    });
    expect(res.status).toBe(200);
    expect(res.json.notes.map((n) => n.id)).toEqual([recent, old]);
    expect(res.json.notes[1]).toMatchObject({
      body: 'Corrigida',
      created_at: new Date(now - 3 * DAY).toISOString(),
      edited_at: new Date(now).toISOString(),
    });
    expect(res.json.events.map((e) => [e.type, e.created_at])).toEqual([
      ['note_edited', new Date(now).toISOString()],
      ['edited', new Date(now - 2 * DAY).toISOString()],
    ]);
    expect(res.json.events[1]?.id).toBe(edited);
  });
});

describe('mergeNoteContent', () => {
  const current = { body: 'Liguei', isContact: true, channel: 'ligacao' as const };

  it('campo ausente mantém o valor e o canal anda com is_contact', () => {
    expect(mergeNoteContent(current, { body: 'Novo', is_contact: undefined, channel: undefined })).toEqual({
      body: 'Novo',
      isContact: true,
      channel: 'ligacao',
    });
    expect(mergeNoteContent(current, { body: undefined, is_contact: false, channel: null })).toEqual({
      body: 'Liguei',
      isContact: false,
      channel: null,
    });
  });

  it('noteContentChanged só é falso para o mesmo conteúdo', () => {
    expect(noteContentChanged(current, { ...current })).toBe(false);
    expect(noteContentChanged(current, { ...current, channel: 'whatsapp' })).toBe(true);
    expect(noteContentChanged(current, { ...current, body: 'Outro' })).toBe(true);
  });
});
