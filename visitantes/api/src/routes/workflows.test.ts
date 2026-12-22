// Rotas de workflows pelo handler da Lambda, contra o PGlite com as migrations reais
// (Req. 5.1, 5.2, 5.3, 5.11, 5.12, 5.13, 2.4).
//
// As exclusões em lote rodam com `batchSize` pequeno (rota trocada só na chamada, por `deps.routes`)
// e um `Db` que conta as linhas alteradas em cada transação confirmada, para conferir que nenhum lote
// passa do limite.
import { nameKey } from '@visitantes/shared/names';
import { describe, expect, it } from 'vitest';
import { setDb, type Db, type QueryResult, type Row } from '../db/client.ts';
import { ROUTES, type Method, type RouteHandler } from '../router.ts';
import { call, useApi } from '../test/call.ts';
import {
  createSession,
  createTag,
  createVisitor,
  createWorkflow,
  seedOrg,
  type SeededOrg,
  type TestSession,
  type WorkflowRow,
} from '../test/factories.ts';
import { createDeleteWorkflowRoute, type WorkflowJson } from './workflows.ts';

const t = useApi();

const DUPLICATE = { error: 'Já existe um workflow, etapa ou tag com este nome' };
const FORBIDDEN = { error: 'Você não tem permissão para executar esta ação.' };
const NOT_FOUND = { error: 'Não encontrado' };

/** Modelo inicial escrito a partir da Req. 5.2, sem importar a constante do código. */
const REQ_5_2 = [
  { name: 'Primeira visita', kind: 'open' },
  { name: 'Contato feito', kind: 'open' },
  { name: 'Voltou ao grupo', kind: 'open' },
  { name: 'Integrado', kind: 'done' },
  { name: 'Desistiu', kind: 'dropped' },
];

type Seeded = SeededOrg & { gestorSession: TestSession; acolhedorSession: TestSession };

async function seed(): Promise<Seeded> {
  const s = await seedOrg(t().admin);
  return {
    ...s,
    gestorSession: await createSession(t().admin, s.gestor),
    acolhedorSession: await createSession(t().admin, s.acolhedor),
  };
}

function withRoute(method: Method, path: string, handler: RouteHandler) {
  return { routes: ROUTES.map((r) => (r.method === method && r.path === path ? { ...r, handler } : r)) };
}

/** `Db` que registra as linhas alteradas (INSERT, UPDATE, DELETE) de cada transação confirmada. */
function countingDb(base: Db): { db: Db; committed: number[] } {
  const committed: number[] = [];
  const db: Db = {
    async connect() {
      const conn = await base.connect();
      let rows = 0;
      return {
        async query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
          const verb = text.trimStart().split(/\s/, 1)[0]?.toUpperCase();
          if (verb === 'BEGIN') rows = 0;
          const result = await conn.query<R>(text, params);
          if (verb === 'INSERT' || verb === 'UPDATE' || verb === 'DELETE') rows += result.rowCount ?? 0;
          if (verb === 'COMMIT') committed.push(rows);
          return result;
        },
        release: (destroy?: boolean) => conn.release(destroy),
      };
    },
  };
  return { db, committed };
}

async function withCountingDb<T>(fn: () => Promise<T>): Promise<{ result: T; committed: number[] }> {
  const counting = countingDb(t().db);
  setDb(counting.db);
  try {
    return { result: await fn(), committed: counting.committed };
  } finally {
    setDb(t().db);
  }
}

async function workflowRow(id: string) {
  const { rows } = await t().admin.query<{ name: string; name_key: string; unique_slot: string; archived_at: Date | null }>(
    'SELECT name, name_key, unique_slot, archived_at FROM workflows WHERE id = $1',
    [id],
  );
  return rows[0] ?? null;
}

async function countWhere(table: string, column: string, id: string): Promise<number> {
  const { rows } = await t().admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [id]);
  return rows[0]?.n ?? 0;
}

describe('POST /api/workflows', () => {
  it('com useTemplate cria as etapas do modelo inicial (Req. 5.2); sem ele, nenhuma etapa', async () => {
    const { gestorSession, org, gestor } = await seed();
    const res = await call<{ workflow: WorkflowJson }>('POST', '/api/workflows', {
      session: gestorSession,
      body: { name: '  Integração   2027 ', useTemplate: true },
    });
    expect(res.status).toBe(201);
    const wf = res.json.workflow;
    expect(wf.name).toBe('Integração 2027');
    expect(wf.archived_at).toBeNull();
    expect(wf.stages.map((s) => ({ name: s.name, kind: s.kind, position: s.position }))).toEqual(
      REQ_5_2.map((s, i) => ({ ...s, position: i })),
    );

    const { rows } = await t().admin.query(
      `SELECT w.organization_id, w.name_key AS workflow_key, w.unique_slot, w.created_by,
              s.name, s.name_key AS stage_key, s.position, s.kind, s.organization_id AS stage_org
         FROM workflows w JOIN stages s ON s.workflow_id = w.id WHERE w.id = $1 ORDER BY s.position`,
      [wf.id],
    );
    expect(rows).toEqual(
      REQ_5_2.map((s, i) => ({
        organization_id: org.id,
        workflow_key: 'integração 2027',
        unique_slot: 'active',
        created_by: gestor.id,
        name: s.name,
        stage_key: nameKey(s.name),
        position: i,
        kind: s.kind,
        stage_org: org.id,
      })),
    );

    const empty = await call<{ workflow: WorkflowJson }>('POST', '/api/workflows', {
      session: gestorSession,
      body: { name: 'Sem modelo' },
    });
    expect(empty.status).toBe(201);
    expect(empty.json.workflow.stages).toEqual([]);
    expect(await countWhere('stages', 'workflow_id', empty.json.workflow.id)).toBe(0);
  });

  it('nome repetido só conta entre os ativos da organização, sem diferença de maiúsculas e espaços (Req. 5.3)', async () => {
    const { gestorSession, org } = await seed();
    await createWorkflow(t().admin, { org, name: 'Integração' });
    await createWorkflow(t().admin, { org, name: 'Recomeço', archived: true, stages: [] });
    const other = await seed();
    await createWorkflow(t().admin, { org: other.org, name: 'Páscoa' });

    const post = (name: string) => call('POST', '/api/workflows', { session: gestorSession, body: { name } });
    const dup = await post('  INTEGRAÇÃO ');
    expect(dup.status).toBe(409);
    expect(dup.json).toEqual(DUPLICATE);
    expect((await post('recomeço')).status).toBe(201); // o arquivado libera o nome
    expect((await post('páscoa')).status).toBe(201); // outra organização
    expect((await post('Integracao')).status).toBe(201); // acentos contam
    expect((await post('RECOMEÇO')).status).toBe(409); // agora há um ativo
  });

  it('nome vazio → 422; Acolhedor → 403 antes de validar o corpo', async () => {
    const { gestorSession, acolhedorSession } = await seed();
    const empty = await call('POST', '/api/workflows', { session: gestorSession, body: { name: '   ' } });
    expect(empty.status).toBe(422);
    expect(empty.json).toEqual({ error: 'Informe o nome do workflow', field: 'name' });
    for (const body of [{ name: 'Novo', useTemplate: true }, { name: '' }]) {
      const res = await call('POST', '/api/workflows', { session: acolhedorSession, body });
      expect(res.status).toBe(403);
      expect(res.json).toEqual(FORBIDDEN);
    }
  });
});

describe('GET /api/workflows', () => {
  it('Gestor e Acolhedor veem os workflows da própria organização com as etapas; ativos antes dos arquivados', async () => {
    const s = await seed();
    const archived = await createWorkflow(t().admin, { org: s.org, name: 'Antigo', archived: true });
    const zeta = await createWorkflow(t().admin, { org: s.org, name: 'Zeta', stages: [] });
    await seed(); // outra organização

    for (const session of [s.gestorSession, s.acolhedorSession]) {
      const res = await call<{ workflows: WorkflowJson[] }>('GET', '/api/workflows', { session });
      expect(res.status).toBe(200);
      const ids = res.json.workflows.map((w) => w.id);
      expect(ids).toEqual([s.workflow.id, zeta.id, archived.id]); // "Workflow N" < "Zeta"; depois o arquivado
      const first = res.json.workflows[0];
      expect(first?.stages.map((st) => [st.id, st.position])).toEqual(s.workflow.stages.map((st) => [st.id, st.position]));
      expect(first?.stages[0]).toEqual({
        id: s.workflow.stages[0]?.id,
        name: 'Primeira visita',
        position: 0,
        color: s.workflow.stages[0]?.color,
        expected_days: s.workflow.stages[0]?.expectedDays,
        kind: 'open',
      });
      expect(res.json.workflows[2]?.archived_at).toBe(archived.archivedAt?.toISOString());
    }
  });
});

describe('PATCH /api/workflows/:id', () => {
  it('renomeia e atualiza name_key; nome de outro ativo → 409; a mesma grafia diferente é aceita', async () => {
    const { gestorSession, org, workflow } = await seed();
    await createWorkflow(t().admin, { org, name: 'Jovens' });
    const old = await createWorkflow(t().admin, { org, name: 'Casais', archived: true, stages: [] });
    const patch = (id: string, name: string) =>
      call<{ workflow: WorkflowJson }>('PATCH', `/api/workflows/${id}`, { session: gestorSession, body: { name } });

    const ok = await patch(workflow.id, '  Acolhimento   Domingo ');
    expect(ok.status).toBe(200);
    expect(ok.json.workflow).toMatchObject({ id: workflow.id, name: 'Acolhimento Domingo', archived_at: null });
    expect(ok.json.workflow.stages).toHaveLength(5);
    expect(await workflowRow(workflow.id)).toMatchObject({ name: 'Acolhimento Domingo', name_key: 'acolhimento domingo' });

    const dup = await patch(workflow.id, 'JOVENS');
    expect(dup.status).toBe(409);
    expect(dup.json).toEqual(DUPLICATE);
    expect((await workflowRow(workflow.id))?.name).toBe('Acolhimento Domingo');

    expect((await patch(workflow.id, 'ACOLHIMENTO domingo')).status).toBe(200);
    expect((await patch(workflow.id, 'Casais')).status).toBe(200); // só o arquivado tinha o nome
    expect((await patch(old.id, 'Jovens')).status).toBe(200); // arquivado nunca conflita
    expect(await workflowRow(old.id)).toMatchObject({ name: 'Jovens', unique_slot: old.id });
  });
});

describe('DELETE /api/workflows/:id', () => {
  it('sem visitantes: apaga as etapas e o workflow (Req. 5.11)', async () => {
    const { gestorSession, org } = await seed();
    const wf = await createWorkflow(t().admin, { org, name: 'Vazio' });
    const res = await call('DELETE', `/api/workflows/${wf.id}`, { session: gestorSession });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ outcome: 'deleted' });
    expect(await workflowRow(wf.id)).toBeNull();
    expect(await countWhere('stages', 'workflow_id', wf.id)).toBe(0);
  });

  it('com visitantes: arquiva, mantém os dados e libera o nome (Req. 5.12)', async () => {
    const s = await seed();
    const before = await workflowRow(s.workflow.id);
    const res = await call<{ outcome: string; workflow: WorkflowJson }>('DELETE', `/api/workflows/${s.workflow.id}`, {
      session: s.gestorSession,
    });
    expect(res.status).toBe(200);
    expect(res.json.outcome).toBe('archived');
    expect(res.json.workflow.id).toBe(s.workflow.id);
    expect(res.json.workflow.archived_at).not.toBeNull();
    expect(res.json.workflow.stages).toHaveLength(5);

    const row = await workflowRow(s.workflow.id);
    expect(row).toMatchObject({ name: before?.name, unique_slot: s.workflow.id });
    expect(row?.archived_at).toBeInstanceOf(Date);
    expect(await countWhere('visitors', 'workflow_id', s.workflow.id)).toBe(1);
    expect(await countWhere('visitor_tags', 'visitor_id', s.visitor.id)).toBe(1);
    expect(await countWhere('stages', 'workflow_id', s.workflow.id)).toBe(5);

    // O nome fica livre para um workflow ativo
    const again = await call('POST', '/api/workflows', { session: s.gestorSession, body: { name: s.workflow.name } });
    expect(again.status).toBe(201);
    // Repetir o DELETE de um arquivado com visitantes não muda nada
    const twice = await call<{ outcome: string }>('DELETE', `/api/workflows/${s.workflow.id}`, { session: s.gestorSession });
    expect(twice.json.outcome).toBe('archived');
    expect((await workflowRow(s.workflow.id))?.archived_at).toEqual(row?.archived_at);
  });

  it('com importação em andamento (menos de 15 min) arquiva em vez de apagar', async () => {
    const { gestorSession, org, gestor } = await seed();
    const wf = await createWorkflow(t().admin, { org, name: 'Importando' });
    const imp = await insertImport(wf, gestor.id, 'running');
    await createVisitor(t().admin, { workflow: wf, visible: false, importId: imp });
    const res = await call<{ outcome: string }>('DELETE', `/api/workflows/${wf.id}`, { session: gestorSession });
    expect(res.json.outcome).toBe('archived');
    expect(await countWhere('visitors', 'workflow_id', wf.id)).toBe(1);
  });

  it('só com sobras de importação: apaga visitantes, tags, notas, eventos, importações, etapas e o workflow em lotes', async () => {
    const s = await seed();
    const { org, gestor } = s;
    const wf = await createWorkflow(t().admin, { org, name: 'Sobras' });
    const keep = await createWorkflow(t().admin, { org, name: 'Outro' });
    const imp = await insertImport(wf, gestor.id, 'failed');
    const tag = await createTag(t().admin, { org });
    for (let i = 0; i < 7; i++) {
      const v = await createVisitor(t().admin, { workflow: wf, visible: false, importId: imp, tags: [tag, s.tag] });
      await insertEvent(v.id, org.id, wf.stages[0]?.id ?? '');
      if (i < 3) await insertNote(v.id, org.id);
    }
    // Outro workflow da organização, com sobra também: não é tocado
    const other = await createVisitor(t().admin, { workflow: keep, visible: false, importId: imp, tags: [tag] });
    await insertEvent(other.id, org.id, keep.stages[0]?.id ?? '');

    const batchSize = 4;
    const { result: res, committed } = await withCountingDb(() =>
      call<{ outcome: string }>('DELETE', `/api/workflows/${wf.id}`, {
        session: s.gestorSession,
        deps: withRoute('DELETE', '/api/workflows/:id', createDeleteWorkflowRoute({ batchSize })),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ outcome: 'deleted' });

    // Linhas por transação, na ordem do cabeçalho de routes/workflows.ts: arquivamento; 14 tags;
    // 3 notas; 7 eventos; 7 visitantes; 1 importação; por fim 5 etapas + o workflow.
    expect(committed).toEqual([1, 4, 4, 4, 2, 3, 4, 3, 4, 3, 1, 6]);
    expect(Math.max(...committed.slice(0, -1))).toBeLessThanOrEqual(batchSize);

    expect(await workflowRow(wf.id)).toBeNull();
    const left = await t().admin.query<{ visitors: number; tags: number; notes: number; events: number; imports: number; stages: number }>(
      `SELECT (SELECT count(*)::int FROM visitors WHERE workflow_id = $1) AS visitors,
              (SELECT count(*)::int FROM visitor_tags vt WHERE NOT EXISTS (SELECT 1 FROM visitors v WHERE v.id = vt.visitor_id)) AS tags,
              (SELECT count(*)::int FROM notes n WHERE NOT EXISTS (SELECT 1 FROM visitors v WHERE v.id = n.visitor_id)) AS notes,
              (SELECT count(*)::int FROM visitor_events e WHERE NOT EXISTS (SELECT 1 FROM visitors v WHERE v.id = e.visitor_id)) AS events,
              (SELECT count(*)::int FROM imports WHERE workflow_id = $1) AS imports,
              (SELECT count(*)::int FROM stages WHERE workflow_id = $1) AS stages`,
      [wf.id],
    );
    expect(left.rows).toEqual([{ visitors: 0, tags: 0, notes: 0, events: 0, imports: 0, stages: 0 }]);
    // O resto da organização continua
    expect(await countWhere('visitors', 'workflow_id', keep.id)).toBe(1);
    expect(await countWhere('visitor_tags', 'visitor_id', other.id)).toBe(1);
    expect(await countWhere('visitor_events', 'visitor_id', other.id)).toBe(1);
    expect(await countWhere('visitors', 'id', s.visitor.id)).toBe(1);
    expect(await countWhere('tags', 'id', tag.id)).toBe(1);
  });

  it('exclusão interrompida (workflow já arquivado, sobras pela metade) termina ao repetir o DELETE', async () => {
    const { gestorSession, org, gestor } = await seed();
    const wf = await createWorkflow(t().admin, { org, name: 'Interrompido' });
    const imp = await insertImport(wf, gestor.id, 'failed');
    const tag = await createTag(t().admin, { org });
    const visitors = [];
    for (let i = 0; i < 4; i++) visitors.push(await createVisitor(t().admin, { workflow: wf, visible: false, importId: imp, tags: [tag] }));
    // Estado de uma exclusão parada no meio: passo 1 feito, metade das tags já apagadas
    await t().admin.query("UPDATE workflows SET archived_at = now(), unique_slot = id::text WHERE id = $1", [wf.id]);
    await t().admin.query('DELETE FROM visitor_tags WHERE visitor_id = ANY($1::uuid[])', [visitors.slice(0, 2).map((v) => v.id)]);

    const res = await call('DELETE', `/api/workflows/${wf.id}`, { session: gestorSession });
    expect(res.json).toEqual({ outcome: 'deleted' });
    expect(await workflowRow(wf.id)).toBeNull();
    expect(await countWhere('visitors', 'workflow_id', wf.id)).toBe(0);
  });
});

describe('permissões e organização', () => {
  it('Acolhedor → 403 em PATCH e DELETE, sem mudar nada (Req. 5.13)', async () => {
    const { acolhedorSession, workflow } = await seed();
    const patch = await call('PATCH', `/api/workflows/${workflow.id}`, { session: acolhedorSession, body: { name: 'X' } });
    expect(patch.status).toBe(403);
    expect(patch.json).toEqual(FORBIDDEN);
    const del = await call('DELETE', `/api/workflows/${workflow.id}`, { session: acolhedorSession });
    expect(del.status).toBe(403);
    expect(await workflowRow(workflow.id)).toMatchObject({ name: workflow.name, archived_at: null, unique_slot: 'active' });
  });

  it('workflow de outra organização, inexistente ou id malformado → 404 (Req. 2.4)', async () => {
    const mine = await seed();
    const theirs = await seed();
    for (const id of [theirs.workflow.id, '00000000-0000-4000-8000-000000000000', 'nao-e-uuid']) {
      const patch = await call('PATCH', `/api/workflows/${id}`, { session: mine.gestorSession, body: { name: 'Meu' } });
      expect(patch.status, id).toBe(404);
      expect(patch.json).toEqual(NOT_FOUND);
      expect((await call('DELETE', `/api/workflows/${id}`, { session: mine.gestorSession })).status, id).toBe(404);
    }
    // Acolhedor também recebe 404 (e não 403) no workflow de outra organização
    const res = await call('DELETE', `/api/workflows/${theirs.workflow.id}`, { session: mine.acolhedorSession });
    expect(res.status).toBe(404);
    expect(await workflowRow(theirs.workflow.id)).toMatchObject({ name: theirs.workflow.name, archived_at: null });
  });
});

// ---------------------------------------------------------------------------
// Dados auxiliares gravados direto no banco
// ---------------------------------------------------------------------------

async function insertImport(wf: WorkflowRow, createdBy: string, status: 'running' | 'failed'): Promise<string> {
  const { rows } = await t().admin.query<{ id: string }>(
    `INSERT INTO imports (organization_id, workflow_id, stage_id, created_by, status, total_rows)
     VALUES ($1, $2, $3, $4, $5, 10) RETURNING id`,
    [wf.organizationId, wf.id, wf.stages[0]?.id, createdBy, status],
  );
  return rows[0]?.id ?? '';
}

async function insertEvent(visitorId: string, orgId: string, stageId: string): Promise<void> {
  await t().admin.query(
    `INSERT INTO visitor_events (organization_id, visitor_id, type, origin, to_stage_id, to_stage_name, to_position, to_kind)
     VALUES ($1, $2, 'created', 'importacao', $3, 'Primeira visita', 0, 'open')`,
    [orgId, visitorId, stageId],
  );
}

async function insertNote(visitorId: string, orgId: string): Promise<void> {
  await t().admin.query("INSERT INTO notes (organization_id, visitor_id, author_name, body) VALUES ($1, $2, 'Ana', 'Ligar')", [
    orgId,
    visitorId,
  ]);
}
