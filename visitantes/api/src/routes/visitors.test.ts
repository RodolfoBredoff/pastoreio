// Cadastro, detalhe, edição e exclusão de visitantes pelo handler da Lambda, contra o PGlite com as
// migrations reais (Req. 6.1–6.10, 8.5, 9.1–9.9, 16.6, 2.4).
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Db, DbConnection, QueryResult, Row } from '../db/client.ts';
import { getDb } from '../db/client.ts';
import { ROUTES, type Route } from '../router.ts';
import { call, useApi } from '../test/call.ts';
import {
  createEvent,
  createNote,
  createSession,
  createTag,
  createUser,
  createVisitor,
  createWorkflow,
  seedOrg,
  type TestSession,
} from '../test/factories.ts';
import { createDeleteVisitorRoute, deleteVisitorInBatches, type EventJson, type NoteJson, type VisitorJson } from './visitors.ts';

const t = useApi();

const NOT_FOUND = { error: 'Não encontrado' };
const FORBIDDEN = { error: 'Você não tem permissão para executar esta ação.' };
const INVALID_RESPONSIBLE = {
  error: 'Escolha como Responsável um usuário ativo da organização.',
  field: 'responsible_id',
};

type VisitorBody = { visitor: VisitorJson };
type DetailBody = VisitorBody & { notes: NoteJson[]; events: EventJson[] };

async function seed() {
  const a = await seedOrg(t().admin);
  const gestorSession = await createSession(t().admin, a.gestor);
  const acolhedorSession = await createSession(t().admin, a.acolhedor);
  return { ...a, gestorSession, acolhedorSession };
}

const post = (session: TestSession, workflowId: string, body: unknown, now?: number) =>
  call<VisitorBody>('POST', `/api/workflows/${workflowId}/visitors`, {
    session,
    body,
    ...(now === undefined ? {} : { deps: { now: () => now } }),
  });
const get = (session: TestSession, id: string) => call<DetailBody>('GET', `/api/visitors/${id}`, { session });
const patch = (session: TestSession, id: string, body: unknown) =>
  call<VisitorBody>('PATCH', `/api/visitors/${id}`, { session, body });
const del = (session: TestSession, id: string, routes?: readonly Route[]) =>
  call('DELETE', `/api/visitors/${id}`, { session, ...(routes ? { deps: { routes } } : {}) });

type EventRow = {
  type: string;
  origin: string;
  to_stage_id: string | null;
  to_stage_name: string | null;
  to_position: number | null;
  to_kind: string | null;
  from_responsible_name: string | null;
  to_responsible_name: string | null;
  actor_id: string | null;
  actor_name: string | null;
  created_at: Date;
};

async function eventsOf(visitorId: string): Promise<EventRow[]> {
  const { rows } = await t().admin.query<EventRow>(
    `SELECT type, origin, to_stage_id, to_stage_name, to_position, to_kind, from_responsible_name,
            to_responsible_name, actor_id, actor_name, created_at
       FROM visitor_events WHERE visitor_id = $1 ORDER BY created_at, type`,
    [visitorId],
  );
  return rows;
}

async function count(table: 'visitors' | 'visitor_tags' | 'notes' | 'visitor_events', where: string, id: string) {
  const { rows } = await t().admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where} = $1`, [id]);
  return rows[0]?.n ?? 0;
}

async function tagIdsOf(visitorId: string): Promise<string[]> {
  const { rows } = await t().admin.query<{ tag_id: string }>(
    'SELECT tag_id FROM visitor_tags WHERE visitor_id = $1 ORDER BY tag_id',
    [visitorId],
  );
  return rows.map((r) => r.tag_id);
}

describe('POST /api/workflows/:id/visitors', () => {
  it('cria na primeira etapa, com a data de hoje em São Paulo, o telefone só com dígitos e o evento created', async () => {
    const a = await seed();
    // 01:30 UTC de 23/12 ainda é 22/12 em São Paulo (UTC-3)
    const now = Date.parse('2026-12-23T01:30:00.000Z');
    const session = await createSession(t().admin, a.gestor, { lastSeenAt: new Date(now) });
    const res = await post(
      session,
      a.workflow.id,
      { full_name: '  Maria   da Silva ', phone: '(11) 98765-4321', email: ' maria@exemplo.com ', origin: 'Convite da Ana' },
      now,
    );
    expect(res.status).toBe(201);
    const first = a.workflow.stages[0]!;
    const v = res.json.visitor;
    expect(v).toEqual({
      id: expect.any(String),
      stage_id: first.id,
      full_name: 'Maria da Silva',
      phone: '11987654321',
      responsible_id: null,
      responsible_name: null,
      tags: [],
      stage_entered_at: new Date(now).toISOString(),
      days_in_stage: 0,
      overdue: false,
      workflow: { id: a.workflow.id, name: a.workflow.name, archived_at: null },
      stage: {
        id: first.id,
        name: first.name,
        position: 0,
        color: first.color,
        expected_days: first.expectedDays,
        kind: 'open',
      },
      email: 'maria@exemplo.com',
      address: null,
      first_visit_date: '2026-12-22',
      origin: 'Convite da Ana',
      notes: null,
      created_by: a.gestor.id,
      created_by_name: a.gestor.name,
      created_at: new Date(now).toISOString(),
      updated_at: new Date(now).toISOString(),
    });

    const { rows } = await t().admin.query<{ visible: boolean; first_visit_date: string; created_by: string }>(
      "SELECT visible, to_char(first_visit_date, 'YYYY-MM-DD') AS first_visit_date, created_by FROM visitors WHERE id = $1",
      [v.id],
    );
    expect(rows).toEqual([{ visible: true, first_visit_date: '2026-12-22', created_by: a.gestor.id }]);
    expect(await eventsOf(v.id)).toEqual([
      {
        type: 'created',
        origin: 'manual',
        to_stage_id: first.id,
        to_stage_name: first.name,
        to_position: 0,
        to_kind: 'open',
        from_responsible_name: null,
        to_responsible_name: null,
        actor_id: a.gestor.id,
        actor_name: a.gestor.name,
        created_at: new Date(now),
      },
    ]);
  });

  it('põe o Acolhedor como Responsável mesmo se ele pedir outro, na etapa escolhida e com as tags', async () => {
    const a = await seed();
    const casal = await createTag(t().admin, { org: a.org, name: 'casal', color: 'pink' });
    const stage = a.workflow.stages[2]!;
    const res = await post(a.acolhedorSession, a.workflow.id, {
      full_name: 'João',
      responsible_id: a.gestor.id,
      stage_id: stage.id,
      tag_ids: [a.tag.id, casal.id],
      first_visit_date: '2026-11-30',
    });
    expect(res.status).toBe(201);
    const v = res.json.visitor;
    expect(v.responsible_id).toBe(a.acolhedor.id);
    expect(v.responsible_name).toBe(a.acolhedor.name);
    expect(v.created_by).toBe(a.acolhedor.id);
    expect(v.stage_id).toBe(stage.id);
    expect(v.first_visit_date).toBe('2026-11-30');
    expect(v.tags).toEqual([
      { id: casal.id, name: 'casal', color: 'pink' },
      { id: a.tag.id, name: a.tag.name, color: a.tag.color },
    ]);
    expect(await tagIdsOf(v.id)).toEqual([a.tag.id, casal.id].sort());
    expect(await eventsOf(v.id)).toMatchObject([
      { type: 'created', to_stage_id: stage.id, to_position: 2, actor_id: a.acolhedor.id, actor_name: a.acolhedor.name },
    ]);
  });

  it('o Gestor escolhe um usuário ativo da organização ou nenhum; recusa convidado, desativado, de fora e inexistente', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const convidado = await createUser(t().admin, { org: a.org, status: 'invited' });
    const desativado = await createUser(t().admin, { org: a.org, status: 'deactivated' });
    for (const id of [convidado.id, desativado.id, outra.acolhedor.id, randomUUID()]) {
      const res = await post(a.gestorSession, a.workflow.id, { full_name: 'Ana', responsible_id: id });
      expect(res.status, id).toBe(422);
      expect(res.json).toEqual(INVALID_RESPONSIBLE);
    }
    expect(await count('visitors', 'workflow_id', a.workflow.id)).toBe(1); // só o do seedOrg

    const escolhido = await post(a.gestorSession, a.workflow.id, { full_name: 'Ana', responsible_id: a.acolhedor.id });
    expect(escolhido.status).toBe(201);
    expect(escolhido.json.visitor).toMatchObject({ responsible_id: a.acolhedor.id, responsible_name: a.acolhedor.name });
    const nenhum = await post(a.gestorSession, a.workflow.id, { full_name: 'Bia', responsible_id: null });
    expect(nenhum.json.visitor.responsible_id).toBeNull();
  });

  it('recusa tag de outra organização e etapa de outro workflow, sem gravar nada', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const outroWorkflow = await createWorkflow(t().admin, { org: a.org });
    const tag = await post(a.gestorSession, a.workflow.id, { full_name: 'Ana', tag_ids: [a.tag.id, outra.tag.id] });
    expect(tag.status).toBe(422);
    expect(tag.json).toEqual({ error: 'Uma das tags escolhidas não existe mais.', field: 'tag_ids' });
    const stage = await post(a.gestorSession, a.workflow.id, { full_name: 'Ana', stage_id: outroWorkflow.stages[0]!.id });
    expect(stage.status).toBe(422);
    expect(stage.json).toEqual({ error: 'Etapa inválida', field: 'stage_id' });
    expect(await count('visitors', 'organization_id', a.org.id)).toBe(1);
    expect(await count('visitor_events', 'organization_id', a.org.id)).toBe(0);
  });

  it('workflow arquivado ou sem etapas: 422; de outra organização ou id malformado: 404', async () => {
    const a = await seed();
    const arquivado = await createWorkflow(t().admin, { org: a.org, archived: true });
    const vazio = await createWorkflow(t().admin, { org: a.org, stages: [] });
    const outra = await seedOrg(t().admin);
    const body = { full_name: 'Ana' };

    expect((await post(a.gestorSession, arquivado.id, body)).json).toEqual({ error: 'Este workflow está arquivado' });
    const semEtapas = await post(a.acolhedorSession, vazio.id, body);
    expect(semEtapas.status).toBe(422);
    expect(semEtapas.json).toEqual({ error: 'Este workflow ainda não tem etapas' });
    for (const id of [outra.workflow.id, 'nao-e-uuid']) {
      const res = await post(a.gestorSession, id, body);
      expect(res.status).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
  });

  it('valida o corpo com mensagens em português', async () => {
    const a = await seed();
    const cases: [unknown, string][] = [
      [{ full_name: '   ' }, 'full_name'],
      [{ full_name: 'Ana', phone: '1234' }, 'phone'],
      [{ full_name: 'Ana', email: 'sem-arroba' }, 'email'],
    ];
    for (const [body, field] of cases) {
      const res = await post(a.gestorSession, a.workflow.id, body);
      expect(res.status).toBe(422);
      expect(res.json).toMatchObject({ field });
    }
  });
});

describe('GET /api/visitors/:id', () => {
  it('devolve o visitante com tags, notas e eventos, do mais novo para o mais antigo', async () => {
    const a = await seed();
    const old = await createNote(t().admin, {
      visitor: a.visitor,
      author: a.acolhedor,
      body: 'Liguei',
      isContact: true,
      channel: 'ligacao',
      createdAt: new Date('2026-12-01T12:00:00Z'),
    });
    const recent = await createNote(t().admin, { visitor: a.visitor, author: a.gestor, createdAt: new Date('2026-12-10T12:00:00Z') });
    const event = await createEvent(t().admin, { visitor: a.visitor, actor: a.gestor, createdAt: new Date('2026-12-05T12:00:00Z') });

    for (const session of [a.gestorSession, a.acolhedorSession]) {
      const res = await get(session, a.visitor.id);
      expect(res.status).toBe(200);
      expect(res.json.visitor).toMatchObject({
        id: a.visitor.id,
        full_name: a.visitor.fullName,
        phone: '11987654321',
        responsible_id: a.acolhedor.id,
        responsible_name: a.acolhedor.name,
        created_by: a.acolhedor.id,
        tags: [{ id: a.tag.id, name: a.tag.name, color: a.tag.color }],
        workflow: { id: a.workflow.id },
        stage: { id: a.workflow.stages[0]!.id },
      });
      expect(res.json.notes.map((n) => n.id)).toEqual([recent, old]);
      expect(res.json.notes[1]).toEqual({
        id: old,
        author_id: a.acolhedor.id,
        author_name: a.acolhedor.name,
        body: 'Liguei',
        is_contact: true,
        channel: 'ligacao',
        created_at: '2026-12-01T12:00:00.000Z',
        edited_at: null,
      });
      expect(res.json.events).toEqual([
        expect.objectContaining({ id: event, type: 'edited', actor_id: a.gestor.id, actor_name: a.gestor.name }),
      ]);
    }
  });

  it('404 para outra organização, Acolhedor que não é o Responsável, visitante não publicado e id malformado', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const semResponsavel = await createVisitor(t().admin, { workflow: a.workflow, createdBy: a.acolhedor });
    const oculto = await createVisitor(t().admin, { workflow: a.workflow, responsible: a.acolhedor, visible: false });
    const cases: [TestSession, string][] = [
      [a.gestorSession, outra.visitor.id],
      [a.acolhedorSession, semResponsavel.id],
      [a.gestorSession, oculto.id],
      [a.acolhedorSession, oculto.id],
      [a.gestorSession, 'nao-e-uuid'],
    ];
    for (const [session, id] of cases) {
      const res = await get(session, id);
      expect(res.status, id).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
  });
});

describe('PATCH /api/visitors/:id', () => {
  it('o Acolhedor que criou e é o Responsável edita o cadastro e as tags; grava um evento edited', async () => {
    const a = await seed();
    const jovem = await createTag(t().admin, { org: a.org, name: 'jovem' });
    const res = await patch(a.acolhedorSession, a.visitor.id, {
      full_name: 'Nome Novo',
      phone: '',
      address: 'Rua A, 10',
      tag_ids: [jovem.id],
      responsible_id: a.acolhedor.id, // o mesmo: não é troca
    });
    expect(res.status).toBe(200);
    expect(res.json.visitor).toMatchObject({
      full_name: 'Nome Novo',
      phone: null,
      address: 'Rua A, 10',
      email: null,
      responsible_id: a.acolhedor.id,
      tags: [{ id: jovem.id, name: 'jovem' }],
    });
    expect(await tagIdsOf(a.visitor.id)).toEqual([jovem.id]);
    expect(await eventsOf(a.visitor.id)).toMatchObject([
      { type: 'edited', origin: 'manual', actor_id: a.acolhedor.id, actor_name: a.acolhedor.name },
    ]);
  });

  it('Acolhedor: 403 se é o Responsável mas não criou, 404 se não é o Responsável, 403 ao trocar o Responsável', async () => {
    const a = await seed();
    const outroAcolhedor = await createUser(t().admin, { org: a.org, role: 'acolhedor' });
    const doGestor = await createVisitor(t().admin, { workflow: a.workflow, responsible: a.acolhedor, createdBy: a.gestor });
    const deOutro = await createVisitor(t().admin, { workflow: a.workflow, responsible: outroAcolhedor });

    const naoCriou = await patch(a.acolhedorSession, doGestor.id, { full_name: 'X' });
    expect(naoCriou.status).toBe(403);
    expect(naoCriou.json).toEqual(FORBIDDEN);
    const naoResponsavel = await patch(a.acolhedorSession, deOutro.id, { full_name: 'X' });
    expect(naoResponsavel.status).toBe(404);
    for (const responsible_id of [outroAcolhedor.id, null]) {
      const troca = await patch(a.acolhedorSession, a.visitor.id, { responsible_id });
      expect(troca.status).toBe(403);
      expect(troca.json).toEqual(FORBIDDEN);
    }
    expect(await count('visitor_events', 'organization_id', a.org.id)).toBe(0);
  });

  it('o Gestor troca o Responsável: evento responsible_changed com os nomes, sem evento edited', async () => {
    const a = await seed();
    const outroAcolhedor = await createUser(t().admin, { org: a.org, role: 'acolhedor', name: 'Carla' });
    const res = await patch(a.gestorSession, a.visitor.id, { responsible_id: outroAcolhedor.id });
    expect(res.status).toBe(200);
    expect(res.json.visitor).toMatchObject({ responsible_id: outroAcolhedor.id, responsible_name: 'Carla' });
    expect(await eventsOf(a.visitor.id)).toMatchObject([
      {
        type: 'responsible_changed',
        from_responsible_name: a.acolhedor.name,
        to_responsible_name: 'Carla',
        actor_id: a.gestor.id,
        actor_name: a.gestor.name,
      },
    ]);

    const limpa = await patch(a.gestorSession, a.visitor.id, { responsible_id: null, notes: 'Mudou de cidade' });
    expect(limpa.json.visitor).toMatchObject({ responsible_id: null, responsible_name: null, notes: 'Mudou de cidade' });
    const events = await eventsOf(a.visitor.id);
    expect(events.map((e) => e.type).sort()).toEqual(['edited', 'responsible_changed', 'responsible_changed']);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'responsible_changed', from_responsible_name: 'Carla', to_responsible_name: null }),
    );
  });

  it('recusa Responsável desativado ou de outra organização e tag de outra organização, sem mudar nada', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const desativado = await createUser(t().admin, { org: a.org, status: 'deactivated' });
    for (const id of [desativado.id, outra.gestor.id]) {
      const res = await patch(a.gestorSession, a.visitor.id, { responsible_id: id, full_name: 'X' });
      expect(res.status).toBe(422);
      expect(res.json).toEqual(INVALID_RESPONSIBLE);
    }
    const tag = await patch(a.gestorSession, a.visitor.id, { tag_ids: [outra.tag.id] });
    expect(tag.status).toBe(422);
    expect(tag.json).toMatchObject({ field: 'tag_ids' });
    expect((await get(a.gestorSession, a.visitor.id)).json.visitor).toMatchObject({
      full_name: a.visitor.fullName,
      responsible_id: a.acolhedor.id,
      tags: [{ id: a.tag.id }],
    });
    expect(await count('visitor_events', 'visitor_id', a.visitor.id)).toBe(0);
  });

  it('PATCH vazio ou só com stage_id dá 422; sem mudança de fato não grava nada', async () => {
    const a = await seed();
    for (const body of [{}, { stage_id: a.workflow.stages[1]!.id }]) {
      const res = await patch(a.gestorSession, a.visitor.id, body);
      expect(res.status).toBe(422);
      expect(res.json).toEqual({ error: 'Nenhuma alteração foi enviada.' });
    }
    const before = (await get(a.gestorSession, a.visitor.id)).json.visitor;
    const same = await patch(a.gestorSession, a.visitor.id, { full_name: a.visitor.fullName, tag_ids: [a.tag.id] });
    expect(same.status).toBe(200);
    expect(same.json.visitor).toEqual(before);
    expect(await count('visitor_events', 'visitor_id', a.visitor.id)).toBe(0);
  });

  it('outra organização: 404', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const res = await patch(a.gestorSession, outra.visitor.id, { full_name: 'X' });
    expect(res.status).toBe(404);
    expect(res.json).toEqual(NOT_FOUND);
  });
});

/** `ROUTES` com o DELETE de visitantes usando lotes de `batchSize` linhas. */
function routesWithBatch(batchSize: number): Route[] {
  return ROUTES.map((route) =>
    route.method === 'DELETE' && route.path === '/api/visitors/:id'
      ? { ...route, handler: createDeleteVisitorRoute({ batchSize }) }
      : route,
  );
}

/** Visitante com 3 tags, 3 notas e 2 eventos (8 filhos). */
async function visitorWithChildren(a: Awaited<ReturnType<typeof seed>>) {
  const tags = [a.tag, await createTag(t().admin, { org: a.org }), await createTag(t().admin, { org: a.org })];
  const v = await createVisitor(t().admin, { workflow: a.workflow, responsible: a.acolhedor, tags });
  for (let i = 0; i < 3; i++) await createNote(t().admin, { visitor: v, author: a.acolhedor });
  for (let i = 0; i < 2; i++) await createEvent(t().admin, { visitor: v, actor: a.gestor });
  return v;
}

async function childrenOf(visitorId: string) {
  return {
    visitor: await count('visitors', 'id', visitorId),
    tags: await count('visitor_tags', 'visitor_id', visitorId),
    notes: await count('notes', 'visitor_id', visitorId),
    events: await count('visitor_events', 'visitor_id', visitorId),
  };
}

describe('DELETE /api/visitors/:id', () => {
  it('o Gestor exclui o visitante com tags, notas e eventos; os outros visitantes ficam', async () => {
    const a = await seed();
    const v = await visitorWithChildren(a);
    await createNote(t().admin, { visitor: a.visitor, author: a.acolhedor });
    const res = await del(a.gestorSession, v.id);
    expect(res.status).toBe(204);
    expect(await childrenOf(v.id)).toEqual({ visitor: 0, tags: 0, notes: 0, events: 0 });
    expect(await childrenOf(a.visitor.id)).toEqual({ visitor: 1, tags: 1, notes: 1, events: 0 });
    expect((await get(a.gestorSession, v.id)).status).toBe(404);
  });

  it('em lotes: nenhuma transação passa de batchSize linhas e o visitante sai na última', async () => {
    const a = await seed();
    const v = await visitorWithChildren(a);
    const result = await deleteVisitorInBatches(getDb(), { orgId: a.org.id, visitorId: v.id }, { batchSize: 3 });
    expect(result.visitorDeleted).toBe(true);
    expect(result.transactions).toEqual([2, 2, 2, 3]); // 8 filhos, 2 por transação, e o visitante junto dos 2 últimos
    expect(await childrenOf(v.id)).toEqual({ visitor: 0, tags: 0, notes: 0, events: 0 });

    // A rota usa o mesmo tamanho de lote quando configurada
    const w = await visitorWithChildren(a);
    const res = await del(a.gestorSession, w.id, routesWithBatch(2));
    expect(res.status).toBe(204);
    expect(await childrenOf(w.id)).toEqual({ visitor: 0, tags: 0, notes: 0, events: 0 });
  });

  it('interrompida no meio, deixa o visitante com menos filhos, e repetir termina a exclusão', async () => {
    const a = await seed();
    const v = await visitorWithChildren(a);
    const target = { orgId: a.org.id, visitorId: v.id };
    await expect(deleteVisitorInBatches(failingSecondCommit(getDb()), target, { batchSize: 3 })).rejects.toThrow(
      'falha simulada no COMMIT',
    );
    // Só o primeiro lote (2 tags) foi confirmado
    expect(await childrenOf(v.id)).toEqual({ visitor: 1, tags: 1, notes: 3, events: 2 });
    const again = await deleteVisitorInBatches(getDb(), target, { batchSize: 3 });
    expect(again.visitorDeleted).toBe(true);
    expect(await childrenOf(v.id)).toEqual({ visitor: 0, tags: 0, notes: 0, events: 0 });
  });

  it('Acolhedor: 403 no visitante dele e 404 no de outro; outra organização: 404; nada é apagado', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const semResponsavel = await createVisitor(t().admin, { workflow: a.workflow });
    const proprio = await del(a.acolhedorSession, a.visitor.id);
    expect(proprio.status).toBe(403);
    expect(proprio.json).toEqual(FORBIDDEN);
    expect((await del(a.acolhedorSession, semResponsavel.id)).status).toBe(404);
    expect((await del(a.gestorSession, outra.visitor.id)).status).toBe(404);
    expect(await childrenOf(a.visitor.id)).toMatchObject({ visitor: 1, tags: 1 });
    expect(await childrenOf(outra.visitor.id)).toMatchObject({ visitor: 1, tags: 1 });
    expect(await count('visitors', 'id', semResponsavel.id)).toBe(1);
  });
});

/** `Db` que repassa tudo, mas falha o segundo COMMIT sem enviá-lo (a transação volta com ROLLBACK). */
function failingSecondCommit(inner: Db): Db {
  let commits = 0;
  return {
    async connect(): Promise<DbConnection> {
      const conn = await inner.connect();
      return {
        async query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
          if (text === 'COMMIT' && ++commits === 2) throw new Error('falha simulada no COMMIT');
          return conn.query<R>(text, params);
        },
        release: (destroy?: boolean) => conn.release(destroy),
      };
    },
  };
}
