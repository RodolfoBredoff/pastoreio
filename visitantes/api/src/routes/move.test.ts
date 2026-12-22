// Movimentação de visitantes pelo handler da Lambda, contra o PGlite com as migrations reais
// (Req. 9.3, 9.5, 10.5, 10.7, 2.4).
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { call, useApi } from '../test/call.ts';
import {
  createSession,
  createTag,
  createUser,
  createVisitor,
  createWorkflow,
  seedOrg,
  type StageRow,
  type TestSession,
} from '../test/factories.ts';
import type { BoardJson, CardJson } from './board.ts';
import type { VisitorJson } from './visitors.ts';

const t = useApi();

const HOUR_MS = 60 * 60 * 1000;
const NOT_FOUND = { error: 'Não encontrado' };
const INVALID_DESTINATION = { error: 'Etapa de destino inválida', field: 'stage_id' };

type VisitorBody = { visitor: VisitorJson };

async function seed() {
  const a = await seedOrg(t().admin);
  const gestorSession = await createSession(t().admin, a.gestor);
  const acolhedorSession = await createSession(t().admin, a.acolhedor);
  return { ...a, gestorSession, acolhedorSession };
}

const withNow = (now?: number) => (now === undefined ? {} : { deps: { now: () => now } });
const move = (session: TestSession, id: string, body: unknown, now?: number) =>
  call<VisitorBody>('POST', `/api/visitors/${id}/move`, { session, body, ...withNow(now) });
const get = (session: TestSession, id: string, now?: number) =>
  call<VisitorBody>('GET', `/api/visitors/${id}`, { session, ...withNow(now) });

/** Colunas de `visitor_events` menos `id` e `visitor_id`. */
const EVENT_FIELDS = `organization_id, type, origin, from_stage_id, to_stage_id, from_stage_name, to_stage_name,
  from_position, to_position, to_kind, movement_status, from_stage_entered_at, from_responsible_name,
  to_responsible_name, actor_id, actor_name, created_at, legacy_id`;

async function eventsOf(visitorId: string): Promise<Record<string, unknown>[]> {
  const { rows } = await t().admin.query(
    `SELECT ${EVENT_FIELDS} FROM visitor_events WHERE visitor_id = $1 ORDER BY created_at`,
    [visitorId],
  );
  return rows;
}

async function countEvents(orgId: string): Promise<number> {
  const { rows } = await t().admin.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM visitor_events WHERE organization_id = $1',
    [orgId],
  );
  return rows[0]?.n ?? 0;
}

type VisitorState = { stage_id: string; stage_entered_at: Date; updated_at: Date };

async function stateOf(visitorId: string): Promise<VisitorState | undefined> {
  const { rows } = await t().admin.query<VisitorState>(
    'SELECT stage_id, stage_entered_at, updated_at FROM visitors WHERE id = $1',
    [visitorId],
  );
  return rows[0];
}

/** Evento `moved` esperado de `from` para `to`. */
function movedEvent(input: {
  orgId: string;
  from: StageRow;
  to: StageRow;
  status: string;
  fromEnteredAt: Date;
  actor: { id: string; name: string };
  at: number;
}) {
  return {
    organization_id: input.orgId,
    type: 'moved',
    origin: 'manual',
    from_stage_id: input.from.id,
    to_stage_id: input.to.id,
    from_stage_name: input.from.name,
    to_stage_name: input.to.name,
    from_position: input.from.position,
    to_position: input.to.position,
    to_kind: input.to.kind,
    movement_status: input.status,
    from_stage_entered_at: input.fromEnteredAt,
    from_responsible_name: null,
    to_responsible_name: null,
    actor_id: input.actor.id,
    actor_name: input.actor.name,
    created_at: new Date(input.at),
    legacy_id: null,
  };
}

const CARD_KEYS: readonly (keyof CardJson)[] = [
  'id',
  'stage_id',
  'full_name',
  'phone',
  'responsible_id',
  'responsible_name',
  'tags',
  'stage_entered_at',
  'days_in_stage',
  'overdue',
];

function cardOf(v: VisitorJson): CardJson {
  return Object.fromEntries(CARD_KEYS.map((k) => [k, v[k]])) as CardJson;
}

describe('POST /api/visitors/:id/move', () => {
  it('avança, retrocede, encerra e conclui: troca a etapa, zera a data de entrada e grava o evento moved', async () => {
    const a = await seed();
    // Etapas do modelo: 0 Primeira visita, 1 Contato feito, 2 Voltou ao grupo (em andamento),
    // 3 Integrado (concluído), 4 Desistiu (encerrado)
    const [primeira, contato, voltou, integrado, desistiu] = a.workflow.stages as [StageRow, StageRow, StageRow, StageRow, StageRow];
    const t0 = new Date('2026-12-01T12:00:00.000Z');
    const t1 = Date.parse('2026-12-10T12:00:00.000Z');
    const session = await createSession(t().admin, a.gestor, { lastSeenAt: new Date(t1) });
    const v = await createVisitor(t().admin, { workflow: a.workflow, stage: primeira, stageEnteredAt: t0 });

    const steps: { to: StageRow; status: string }[] = [
      { to: voltou, status: 'avancou' },
      { to: contato, status: 'retrocedeu' },
      { to: desistiu, status: 'encerrou' },
      // Posição menor que a de origem, mas o tipo do destino decide (Property 15)
      { to: integrado, status: 'concluiu' },
    ];
    const expected: ReturnType<typeof movedEvent>[] = [];
    let from = primeira;
    let fromEnteredAt = t0;
    for (const [i, step] of steps.entries()) {
      const at = t1 + i * HOUR_MS;
      const res = await move(session, v.id, { stage_id: step.to.id }, at);
      expect(res.status, step.status).toBe(200);
      expect(res.json.visitor).toMatchObject({
        id: v.id,
        stage_id: step.to.id,
        stage_entered_at: new Date(at).toISOString(),
        days_in_stage: 0,
        overdue: false,
        updated_at: new Date(at).toISOString(),
        stage: { id: step.to.id, name: step.to.name, position: step.to.position, kind: step.to.kind },
        workflow: { id: a.workflow.id },
      });
      expect(await stateOf(v.id)).toEqual({ stage_id: step.to.id, stage_entered_at: new Date(at), updated_at: new Date(at) });
      expected.push(movedEvent({ orgId: a.org.id, from, to: step.to, status: step.status, fromEnteredAt, actor: a.gestor, at }));
      from = step.to;
      fromEnteredAt = new Date(at);
    }
    expect(await eventsOf(v.id)).toEqual(expected);

    // O detalhe mostra os eventos, do mais novo para o mais antigo
    const detail = await call<{ events: { type: string; movement_status: string }[] }>('GET', `/api/visitors/${v.id}`, {
      session,
      ...withNow(t1 + 4 * HOUR_MS),
    });
    expect(detail.json.events.map((e) => e.movement_status)).toEqual(['concluiu', 'encerrou', 'retrocedeu', 'avancou']);
  });

  it('para a etapa em que o visitante já está: 200 com o visitante como está, sem evento e sem mudar a data de entrada', async () => {
    const a = await seed();
    const now = Date.parse('2026-12-15T12:00:00.000Z');
    const session = await createSession(t().admin, a.acolhedor, { lastSeenAt: new Date(now) });
    const before = await stateOf(a.visitor.id);
    const detail = await get(session, a.visitor.id, now);
    expect(detail.status).toBe(200);

    // O esquema aceita o id em maiúsculas e o converte; continua sendo a mesma etapa
    for (const stageId of [a.visitor.stageId, a.visitor.stageId.toUpperCase()]) {
      const res = await move(session, a.visitor.id, { stage_id: stageId }, now);
      expect(res.status).toBe(200);
      expect(res.json.visitor).toEqual(detail.json.visitor);
    }
    expect(await stateOf(a.visitor.id)).toEqual(before);
    expect(await countEvents(a.org.id)).toBe(0);
  });

  it('destino fora do workflow do visitante ou corpo inválido: 422 em stage_id, sem mudar nada', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const outroWorkflow = await createWorkflow(t().admin, { org: a.org });
    const before = await stateOf(a.visitor.id);
    for (const stageId of [outroWorkflow.stages[1]!.id, outra.workflow.stages[1]!.id, randomUUID()]) {
      const res = await move(a.gestorSession, a.visitor.id, { stage_id: stageId });
      expect(res.status, stageId).toBe(422);
      expect(res.json).toEqual(INVALID_DESTINATION);
    }
    const malformed = await move(a.gestorSession, a.visitor.id, { stage_id: 'nao-e-uuid' });
    expect(malformed.status).toBe(422);
    expect(malformed.json).toEqual(INVALID_DESTINATION);
    const missing = await move(a.gestorSession, a.visitor.id, {});
    expect(missing.status).toBe(422);
    expect(missing.json).toEqual({ error: 'Escolha a etapa de destino', field: 'stage_id' });

    expect(await stateOf(a.visitor.id)).toEqual(before);
    expect(await countEvents(a.org.id)).toBe(0);
    expect(await countEvents(outra.org.id)).toBe(0);
  });

  it('o Acolhedor Responsável move, mesmo sem ter criado o visitante; o evento leva o nome dele', async () => {
    const a = await seed();
    const doGestor = await createVisitor(t().admin, { workflow: a.workflow, responsible: a.acolhedor, createdBy: a.gestor });
    const to = a.workflow.stages[1]!;
    const res = await move(a.acolhedorSession, doGestor.id, { stage_id: to.id });
    expect(res.status).toBe(200);
    expect(res.json.visitor).toMatchObject({ stage_id: to.id, responsible_id: a.acolhedor.id });
    expect(await eventsOf(doGestor.id)).toMatchObject([
      { type: 'moved', movement_status: 'avancou', actor_id: a.acolhedor.id, actor_name: a.acolhedor.name },
    ]);
  });

  it('404 para Acolhedor que não é o Responsável, outra organização, visitante não publicado e id malformado', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const outroAcolhedor = await createUser(t().admin, { org: a.org, role: 'acolhedor' });
    const semResponsavel = await createVisitor(t().admin, { workflow: a.workflow, createdBy: a.acolhedor });
    const deOutro = await createVisitor(t().admin, { workflow: a.workflow, responsible: outroAcolhedor });
    const oculto = await createVisitor(t().admin, { workflow: a.workflow, responsible: a.acolhedor, visible: false });
    const to = { stage_id: a.workflow.stages[1]!.id };
    const cases: [TestSession, string, unknown][] = [
      [a.acolhedorSession, semResponsavel.id, to],
      [a.acolhedorSession, deOutro.id, to],
      // A permissão vem antes do corpo: não revela que o visitante existe
      [a.acolhedorSession, deOutro.id, { stage_id: 'nao-e-uuid' }],
      [a.gestorSession, outra.visitor.id, { stage_id: outra.workflow.stages[1]!.id }],
      [a.gestorSession, oculto.id, to],
      [a.acolhedorSession, oculto.id, to],
      [a.gestorSession, 'nao-e-uuid', to],
    ];
    for (const [session, id, body] of cases) {
      const res = await move(session, id, body);
      expect(res.status, id).toBe(404);
      expect(res.json).toEqual(NOT_FOUND);
    }
    for (const v of [semResponsavel, deOutro, oculto, outra.visitor]) {
      expect((await stateOf(v.id))?.stage_id).toBe(v.stageId);
    }
    expect(await countEvents(a.org.id)).toBe(0);
    expect(await countEvents(outra.org.id)).toBe(0);
  });

  it('workflow arquivado: a movimentação é aceita', async () => {
    const a = await seed();
    const arquivado = await createWorkflow(t().admin, { org: a.org, archived: true });
    const v = await createVisitor(t().admin, { workflow: arquivado, responsible: a.acolhedor });
    const to = arquivado.stages[3]!;
    const res = await move(a.acolhedorSession, v.id, { stage_id: to.id });
    expect(res.status).toBe(200);
    expect(res.json.visitor).toMatchObject({ stage_id: to.id, workflow: { id: arquivado.id, archived_at: expect.any(String) } });
    expect(await eventsOf(v.id)).toMatchObject([{ type: 'moved', movement_status: 'concluiu', to_kind: 'done' }]);
  });

  it('o card da resposta é igual ao do quadro logo depois', async () => {
    const a = await seed();
    const now = Date.parse('2026-12-20T15:00:00.000Z');
    const session = await createSession(t().admin, a.gestor, { lastSeenAt: new Date(now) });
    const casal = await createTag(t().admin, { org: a.org, name: 'casal', color: 'pink' });
    const v = await createVisitor(t().admin, {
      workflow: a.workflow,
      responsible: a.acolhedor,
      phone: '(21) 3333-4444',
      tags: [a.tag, casal],
      stageEnteredAt: new Date(now - 10 * 24 * HOUR_MS), // atrasado na primeira etapa (prazo de 3 dias)
    });
    const res = await move(session, v.id, { stage_id: a.workflow.stages[2]!.id }, now);
    expect(res.status).toBe(200);

    const board = await call<BoardJson>('GET', `/api/workflows/${a.workflow.id}/board`, { session, ...withNow(now) });
    expect(board.status).toBe(200);
    const card = board.json.visitors.find((c) => c.id === v.id);
    expect(card).toEqual(cardOf(res.json.visitor));
    expect(card).toMatchObject({ stage_id: a.workflow.stages[2]!.id, days_in_stage: 0, overdue: false });
  });

  it('grava as mesmas linhas que a exclusão de etapa com move_to', async () => {
    const a = await seed();
    const now = Date.parse('2026-12-21T09:00:00.000Z');
    const session = await createSession(t().admin, a.gestor, { lastSeenAt: new Date(now) });
    const [, contato, , integrado] = a.workflow.stages as StageRow[];
    const enteredAt = new Date('2026-12-18T10:00:00.000Z');
    const porRota = await createVisitor(t().admin, { workflow: a.workflow, stage: contato!, stageEnteredAt: enteredAt });
    const porExclusao = await createVisitor(t().admin, { workflow: a.workflow, stage: contato!, stageEnteredAt: enteredAt });

    expect((await move(session, porRota.id, { stage_id: integrado!.id }, now)).status).toBe(200);
    const deleted = await call('DELETE', `/api/workflows/${a.workflow.id}/stages/${contato!.id}`, {
      session,
      query: { move_to: integrado!.id },
      ...withNow(now),
    });
    expect(deleted.status).toBe(200);

    const viaRoute = await eventsOf(porRota.id);
    expect(viaRoute).toEqual([
      movedEvent({ orgId: a.org.id, from: contato!, to: integrado!, status: 'concluiu', fromEnteredAt: enteredAt, actor: a.gestor, at: now }),
    ]);
    expect(await eventsOf(porExclusao.id)).toEqual(viaRoute);
    expect(await stateOf(porExclusao.id)).toEqual(await stateOf(porRota.id));
  });
});
