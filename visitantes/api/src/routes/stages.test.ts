// Rotas de etapas pelo handler da Lambda, contra o PGlite com as migrations reais
// (Req. 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.13, 2.4).
import { nameKey } from '@visitantes/shared/names';
import { describe, expect, it } from 'vitest';
import { setDb, type Db, type QueryResult, type Row } from '../db/client.ts';
import { ROUTES } from '../router.ts';
import { call, useApi } from '../test/call.ts';
import {
  createSession,
  createVisitor,
  createWorkflow,
  seedOrg,
  type SeededOrg,
  type StageRow,
  type TestSession,
} from '../test/factories.ts';
import { createDeleteStageRoute } from './stages.ts';
import type { StageJson } from './workflows.ts';

const t = useApi();

const DAY = 24 * 60 * 60_000;
const DUPLICATE = { error: 'Já existe um workflow, etapa ou tag com este nome' };
const FORBIDDEN = { error: 'Você não tem permissão para executar esta ação.' };
const NOT_FOUND = { error: 'Não encontrado' };
const INVALID_ORDER = { error: 'Envie cada etapa do workflow exatamente uma vez na nova ordem', field: 'stage_ids' };
const INVALID_DESTINATION = { error: 'Escolha outra etapa deste workflow como destino', field: 'move_to' };

type Seeded = SeededOrg & { gestorSession: TestSession; acolhedorSession: TestSession };

async function seed(): Promise<Seeded> {
  const s = await seedOrg(t().admin);
  return {
    ...s,
    gestorSession: await createSession(t().admin, s.gestor),
    acolhedorSession: await createSession(t().admin, s.acolhedor),
  };
}

/** Etapa na posição dada, de um workflow das fábricas ou do workflow de um `seed()`. */
function stage(owner: { stages: StageRow[] } | { workflow: { stages: StageRow[] } }, position: number): StageRow {
  const stages = 'workflow' in owner ? owner.workflow.stages : owner.stages;
  const found = stages[position];
  if (found === undefined) throw new Error(`sem etapa na posição ${position}`);
  return found;
}

/** Ordem de `ORDER BY id` (uuid) do Postgres: a mesma dos textos em hexadecimal minúsculo. */
const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

async function stagesInDb(workflowId: string) {
  const { rows } = await t().admin.query<{ id: string; name: string; position: number }>(
    'SELECT id, name, position FROM stages WHERE workflow_id = $1 ORDER BY position, id',
    [workflowId],
  );
  return rows;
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

describe('POST /api/workflows/:id/stages', () => {
  it('cria depois da última etapa, com os campos enviados ou os padrões (Req. 5.4)', async () => {
    const s = await seed();
    const path = `/api/workflows/${s.workflow.id}/stages`;
    const full = await call<{ stage: StageJson }>('POST', path, {
      session: s.gestorSession,
      body: { name: ' Acompanhamento  mensal ', color: 'purple', expected_days: 30, kind: 'open' },
    });
    expect(full.status).toBe(201);
    expect(full.json.stage).toEqual({
      id: expect.any(String),
      name: 'Acompanhamento mensal',
      position: 5,
      color: 'purple',
      expected_days: 30,
      kind: 'open',
    });
    const plain = await call<{ stage: StageJson }>('POST', path, { session: s.gestorSession, body: { name: 'Arquivo' } });
    expect(plain.json.stage).toMatchObject({ position: 6, color: 'slate', expected_days: null, kind: 'open' });

    const { rows } = await t().admin.query('SELECT name_key, organization_id FROM stages WHERE id = $1', [full.json.stage.id]);
    expect(rows).toEqual([{ name_key: 'acompanhamento mensal', organization_id: s.org.id }]);

    // Workflow sem etapas: a primeira fica na posição 0
    const empty = await createWorkflow(t().admin, { org: s.org, stages: [] });
    const first = await call<{ stage: StageJson }>('POST', `/api/workflows/${empty.id}/stages`, {
      session: s.gestorSession,
      body: { name: 'Única' },
    });
    expect(first.json.stage.position).toBe(0);
  });

  it('nome repetido no workflow (maiúsculas e espaços) → 409; prazo fora de 1..365 ou fracionado → 422', async () => {
    const s = await seed();
    const path = `/api/workflows/${s.workflow.id}/stages`;
    const dup = await call('POST', path, { session: s.gestorSession, body: { name: '  CONTATO   feito ' } });
    expect(dup.status).toBe(409);
    expect(dup.json).toEqual(DUPLICATE);
    // O mesmo nome em outro workflow é aceito
    const other = await createWorkflow(t().admin, { org: s.org, stages: [] });
    expect((await call('POST', `/api/workflows/${other.id}/stages`, { session: s.gestorSession, body: { name: 'Contato feito' } })).status).toBe(201);

    for (const expected_days of [0, 366, 1.5]) {
      const res = await call('POST', path, { session: s.gestorSession, body: { name: 'Prazo', expected_days } });
      expect(res.status, String(expected_days)).toBe(422);
      expect(res.json).toMatchObject({ field: 'expected_days' });
    }
    for (const expected_days of [1, 365]) {
      const res = await call('POST', path, { session: s.gestorSession, body: { name: `Prazo ${expected_days}`, expected_days } });
      expect(res.status, String(expected_days)).toBe(201);
    }
  });
});

describe('PATCH /api/workflows/:id/stages/:stageId', () => {
  it('edita nome, cor, prazo e tipo (Req. 5.5); nome de outra etapa → 409', async () => {
    const s = await seed();
    const target = stage(s, 2);
    const path = `/api/workflows/${s.workflow.id}/stages/${target.id}`;
    const res = await call<{ stage: StageJson }>('PATCH', path, {
      session: s.gestorSession,
      body: { name: 'Voltou  ao Grupo', color: 'green', expected_days: null, kind: 'done' },
    });
    expect(res.status).toBe(200);
    expect(res.json.stage).toEqual({
      id: target.id,
      name: 'Voltou ao Grupo',
      position: 2,
      color: 'green',
      expected_days: null,
      kind: 'done',
    });
    const { rows } = await t().admin.query('SELECT name_key, expected_days, kind FROM stages WHERE id = $1', [target.id]);
    expect(rows).toEqual([{ name_key: nameKey('Voltou ao Grupo'), expected_days: null, kind: 'done' }]);

    const only = await call<{ stage: StageJson }>('PATCH', path, { session: s.gestorSession, body: { expected_days: 21 } });
    expect(only.json.stage).toMatchObject({ name: 'Voltou ao Grupo', expected_days: 21, kind: 'done' });

    const dup = await call('PATCH', path, { session: s.gestorSession, body: { name: 'integrado' } });
    expect(dup.status).toBe(409);
    expect(dup.json).toEqual(DUPLICATE);
    expect((await call('PATCH', path, { session: s.gestorSession, body: {} })).status).toBe(422);
  });
});

describe('PUT /api/workflows/:id/stages/order', () => {
  it('salva uma permutação exata das etapas (Req. 5.8)', async () => {
    const s = await seed();
    const reversed = [...s.workflow.stages].reverse().map((st) => st.id);
    const res = await call<{ stages: StageJson[] }>('PUT', `/api/workflows/${s.workflow.id}/stages/order`, {
      session: s.gestorSession,
      body: { stage_ids: reversed.map((id) => id.toUpperCase()) },
    });
    expect(res.status).toBe(200);
    expect(res.json.stages.map((st) => [st.id, st.position])).toEqual(reversed.map((id, i) => [id, i]));
    expect((await stagesInDb(s.workflow.id)).map((st) => st.id)).toEqual(reversed);
  });

  it('lista com etapa faltando, repetida ou de outro workflow → 422 e a ordem não muda', async () => {
    const s = await seed();
    const ids = s.workflow.stages.map((st) => st.id);
    const other = await createWorkflow(t().admin, { org: s.org });
    const before = await stagesInDb(s.workflow.id);
    const bad = [
      ids.slice(1),
      [...ids.slice(0, 4), ids[0]],
      [...ids, other.stages[0]?.id],
      [...ids.slice(0, 4), other.stages[0]?.id],
    ];
    for (const stage_ids of bad) {
      const res = await call('PUT', `/api/workflows/${s.workflow.id}/stages/order`, {
        session: s.gestorSession,
        body: { stage_ids },
      });
      expect(res.status).toBe(422);
      expect(res.json).toEqual(INVALID_ORDER);
    }
    expect(await stagesInDb(s.workflow.id)).toEqual(before);
  });
});

describe('DELETE /api/workflows/:id/stages/:stageId', () => {
  it('etapa sem visitantes: apaga e recompacta as posições', async () => {
    const s = await seed();
    const target = stage(s, 1); // "Contato feito", vazia
    const res = await call<{ moved: number; stages: StageJson[] }>(
      'DELETE',
      `/api/workflows/${s.workflow.id}/stages/${target.id}`,
      { session: s.gestorSession },
    );
    expect(res.status).toBe(200);
    expect(res.json.moved).toBe(0);
    const expected = s.workflow.stages.filter((st) => st.id !== target.id).map((st, i) => ({ id: st.id, name: st.name, position: i }));
    expect(res.json.stages.map((st) => ({ id: st.id, name: st.name, position: st.position }))).toEqual(expected);
    expect(await stagesInDb(s.workflow.id)).toEqual(expected);

    // A última etapa vazia também pode sair: o workflow fica sem etapas
    const single = await createWorkflow(t().admin, { org: s.org, stages: [{ name: 'Só uma' }] });
    const last = await call('DELETE', `/api/workflows/${single.id}/stages/${stage(single, 0).id}`, {
      session: s.gestorSession,
    });
    expect(last.status).toBe(200);
    expect(await stagesInDb(single.id)).toEqual([]);
  });

  it('etapa com visitantes e sem destino → 409 com a quantidade (Req. 5.9); destino inválido → 422', async () => {
    const s = await seed();
    const first = stage(s, 0); // tem o visitante do seedOrg
    await createVisitor(t().admin, { workflow: s.workflow, stage: first, visible: false }); // sobra de importação conta
    const path = `/api/workflows/${s.workflow.id}/stages/${first.id}`;
    const res = await call('DELETE', path, { session: s.gestorSession });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'Esta etapa tem 2 visitante(s). Escolha para qual etapa movê-los.', visitors: 2 });

    const other = await createWorkflow(t().admin, { org: s.org });
    for (const moveTo of [first.id, other.stages[1]?.id ?? '', 'nao-e-uuid', '00000000-0000-4000-8000-000000000000']) {
      const bad = await call('DELETE', path, { session: s.gestorSession, query: { move_to: moveTo } });
      expect(bad.status, moveTo).toBe(422);
      expect(bad.json).toEqual(INVALID_DESTINATION);
    }
    expect((await stagesInDb(s.workflow.id)).map((st) => st.id)).toEqual(s.workflow.stages.map((st) => st.id));
    const { rows } = await t().admin.query('SELECT count(*)::int AS n FROM visitors WHERE stage_id = $1', [first.id]);
    expect(rows).toEqual([{ n: 2 }]);
  });

  it('com destino: move em lotes com um evento por visitante, apaga a etapa e recompacta (Req. 5.10)', async () => {
    const s = await seed();
    const from = stage(s, 1); // "Contato feito", posição 1
    const to = stage(s, 3); // "Integrado", posição 3, concluído
    const start = Date.now();
    const moving = [];
    for (let i = 0; i < 5; i++) {
      moving.push(await createVisitor(t().admin, { workflow: s.workflow, stage: from, stageEnteredAt: new Date(start - (i + 1) * DAY) }));
    }
    const untouched = s.visitor; // na primeira etapa

    const now = start + 1_000;
    const counting = countingDb(t().db);
    setDb(counting.db);
    let res;
    try {
      res = await call<{ moved: number; stages: StageJson[] }>('DELETE', `/api/workflows/${s.workflow.id}/stages/${from.id}`, {
        session: s.gestorSession,
        query: { move_to: to.id },
        deps: {
          now: () => now,
          routes: ROUTES.map((r) =>
            r.method === 'DELETE' && r.path === '/api/workflows/:id/stages/:stageId'
              ? { ...r, handler: createDeleteStageRoute({ batchSize: 4 }) }
              : r,
          ),
        },
      });
    } finally {
      setDb(t().db);
    }
    expect(res.status).toBe(200);
    expect(res.json.moved).toBe(5);
    // Lotes de 2 visitantes (4 linhas); a última apaga a etapa e recompacta 3 posições
    expect(counting.committed).toEqual([0, 4, 4, 2, 4]);

    const expectedStages = s.workflow.stages.filter((st) => st.id !== from.id).map((st, i) => ({ id: st.id, name: st.name, position: i }));
    expect(res.json.stages.map((st) => ({ id: st.id, name: st.name, position: st.position }))).toEqual(expectedStages);
    expect(await stagesInDb(s.workflow.id)).toEqual(expectedStages);

    const visitors = await t().admin.query<{ id: string; stage_id: string; stage_entered_at: Date }>(
      'SELECT id, stage_id, stage_entered_at FROM visitors WHERE id = ANY($1::uuid[]) ORDER BY id',
      [moving.map((v) => v.id)],
    );
    expect(visitors.rows).toEqual(
      [...moving].sort(byId).map((v) => ({ id: v.id, stage_id: to.id, stage_entered_at: new Date(now) })),
    );
    const events = await t().admin.query(
      `SELECT visitor_id, organization_id, type, origin, from_stage_id, to_stage_id, from_stage_name, to_stage_name,
              from_position, to_position, to_kind, movement_status, from_stage_entered_at, actor_id, actor_name, created_at
         FROM visitor_events ORDER BY visitor_id`,
    );
    expect(events.rows).toEqual(
      [...moving]
        .sort(byId)
        .map((v) => ({
          visitor_id: v.id,
          organization_id: s.org.id,
          type: 'moved',
          origin: 'manual',
          from_stage_id: from.id,
          to_stage_id: to.id,
          from_stage_name: 'Contato feito',
          to_stage_name: 'Integrado',
          from_position: 1,
          to_position: 3,
          to_kind: 'done',
          movement_status: 'concluiu',
          from_stage_entered_at: v.stageEnteredAt,
          actor_id: s.gestor.id,
          actor_name: s.gestor.name,
          created_at: new Date(now),
        })),
    );
    const kept = await t().admin.query('SELECT stage_id FROM visitors WHERE id = $1', [untouched.id]);
    expect(kept.rows).toEqual([{ stage_id: untouched.stageId }]);
  });

  it('movimentação para etapa de posição menor e em andamento grava "retrocedeu"', async () => {
    const s = await seed();
    const from = stage(s, 2);
    const to = stage(s, 0);
    const v = await createVisitor(t().admin, { workflow: s.workflow, stage: from });
    const res = await call('DELETE', `/api/workflows/${s.workflow.id}/stages/${from.id}`, {
      session: s.gestorSession,
      query: { move_to: to.id },
    });
    expect(res.status).toBe(200);
    const { rows } = await t().admin.query(
      'SELECT from_position, to_position, to_kind, movement_status FROM visitor_events WHERE visitor_id = $1',
      [v.id],
    );
    expect(rows).toEqual([{ from_position: 2, to_position: 0, to_kind: 'open', movement_status: 'retrocedeu' }]);
  });
});

describe('permissões e organização', () => {
  it('Acolhedor → 403 em criar, editar, reordenar e excluir etapas, sem mudar nada (Req. 5.13)', async () => {
    const s = await seed();
    const base = `/api/workflows/${s.workflow.id}/stages`;
    const target = stage(s, 1);
    const requests: [string, string, unknown][] = [
      ['POST', base, { name: 'Nova' }],
      ['PATCH', `${base}/${target.id}`, { name: 'Outro nome' }],
      ['PUT', `${base}/order`, { stage_ids: s.workflow.stages.map((st) => st.id).reverse() }],
      ['DELETE', `${base}/${target.id}`, undefined],
    ];
    const before = await stagesInDb(s.workflow.id);
    for (const [method, path, body] of requests) {
      const res = await call(method, path, { session: s.acolhedorSession, ...(body === undefined ? {} : { body }) });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.json).toEqual(FORBIDDEN);
    }
    expect(await stagesInDb(s.workflow.id)).toEqual(before);
  });

  it('workflow ou etapa de outra organização, etapa de outro workflow ou id malformado → 404 (Req. 2.4)', async () => {
    const mine = await seed();
    const theirs = await seed();
    const sibling = await createWorkflow(t().admin, { org: mine.org });
    const cases: [string, string, unknown][] = [
      ['POST', `/api/workflows/${theirs.workflow.id}/stages`, { name: 'Nova' }],
      ['PUT', `/api/workflows/${theirs.workflow.id}/stages/order`, { stage_ids: theirs.workflow.stages.map((st) => st.id) }],
      ['PATCH', `/api/workflows/${theirs.workflow.id}/stages/${stage(theirs, 0).id}`, { name: 'X' }],
      ['PATCH', `/api/workflows/${mine.workflow.id}/stages/${stage(theirs, 0).id}`, { name: 'X' }],
      ['PATCH', `/api/workflows/${mine.workflow.id}/stages/${stage(sibling, 0).id}`, { name: 'X' }],
      ['PATCH', `/api/workflows/${mine.workflow.id}/stages/nao-e-uuid`, { name: 'X' }],
      ['DELETE', `/api/workflows/${theirs.workflow.id}/stages/${stage(theirs, 1).id}`, undefined],
      ['DELETE', `/api/workflows/${mine.workflow.id}/stages/${stage(sibling, 1).id}`, undefined],
    ];
    for (const [method, path, body] of cases) {
      for (const session of [mine.gestorSession, mine.acolhedorSession]) {
        const res = await call(method, path, { session, ...(body === undefined ? {} : { body }) });
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.json).toEqual(NOT_FOUND);
      }
    }
    expect(await stagesInDb(theirs.workflow.id)).toHaveLength(5);
    expect(await stagesInDb(sibling.id)).toHaveLength(5);
  });
});
