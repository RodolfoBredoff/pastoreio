// Quadro do workflow pelo handler da Lambda, contra o PGlite com as migrations reais
// (Req. 9.1, 9.2, 10.1, 10.2, 2.4).
import { describe, expect, it } from 'vitest';
import { call, useApi } from '../test/call.ts';
import { createSession, createTag, createUser, createVisitor, createWorkflow, seedOrg, type TestSession } from '../test/factories.ts';
import type { BoardJson } from './board.ts';

const t = useApi();

const DAY_MS = 24 * 60 * 60 * 1000;

const board = (session: TestSession, workflowId: string, now?: number) =>
  call<BoardJson>('GET', `/api/workflows/${workflowId}/board`, {
    session,
    ...(now === undefined ? {} : { deps: { now: () => now } }),
  });

async function seed() {
  const a = await seedOrg(t().admin);
  const gestorSession = await createSession(t().admin, a.gestor);
  const acolhedorSession = await createSession(t().admin, a.acolhedor);
  return { ...a, gestorSession, acolhedorSession };
}

describe('GET /api/workflows/:id/board', () => {
  it('Gestor vê todos os visitantes publicados do workflow; Acolhedor só os dele; visible = false não aparece', async () => {
    const a = await seed();
    const outroAcolhedor = await createUser(t().admin, { org: a.org, role: 'acolhedor' });
    const semResponsavel = await createVisitor(t().admin, { workflow: a.workflow, createdBy: a.gestor });
    const deOutro = await createVisitor(t().admin, { workflow: a.workflow, responsible: outroAcolhedor });
    await createVisitor(t().admin, { workflow: a.workflow, responsible: a.acolhedor, visible: false });
    const outroWorkflow = await createWorkflow(t().admin, { org: a.org });
    await createVisitor(t().admin, { workflow: outroWorkflow, responsible: a.acolhedor });

    const gestor = await board(a.gestorSession, a.workflow.id);
    expect(gestor.status).toBe(200);
    expect(gestor.json.workflow).toEqual({ id: a.workflow.id, name: a.workflow.name, archived_at: null });
    expect(gestor.json.stages.map((s) => s.id)).toEqual(a.workflow.stages.map((s) => s.id));
    expect(gestor.json.visitors.map((v) => v.id).sort()).toEqual([a.visitor.id, semResponsavel.id, deOutro.id].sort());

    const acolhedor = await board(a.acolhedorSession, a.workflow.id);
    expect(acolhedor.status).toBe(200);
    expect(acolhedor.json.stages).toEqual(gestor.json.stages);
    expect(acolhedor.json.visitors.map((v) => v.id)).toEqual([a.visitor.id]);
  });

  it('cada card traz telefone, tags com nome e cor, Responsável, dias na etapa e Atrasado no instante da requisição', async () => {
    const a = await seed();
    const now = Date.parse('2026-12-22T15:00:00.000Z');
    const session = await createSession(t().admin, a.gestor, { lastSeenAt: new Date(now) });
    const [primeira, , , integrado] = a.workflow.stages; // "Primeira visita" tem prazo de 3 dias
    const casal = await createTag(t().admin, { org: a.org, name: 'casal', color: 'pink' });
    const atrasado = await createVisitor(t().admin, {
      workflow: a.workflow,
      stage: primeira!,
      responsible: a.acolhedor,
      phone: '(21) 3333-4444',
      tags: [a.tag, casal],
      stageEnteredAt: new Date(now - 5 * DAY_MS),
    });
    const emDia = await createVisitor(t().admin, {
      workflow: a.workflow,
      stage: primeira!,
      stageEnteredAt: new Date(now - 3 * DAY_MS),
    });
    const concluido = await createVisitor(t().admin, {
      workflow: a.workflow,
      stage: integrado!,
      stageEnteredAt: new Date(now - 30 * DAY_MS),
    });

    const res = await board(session, a.workflow.id, now);
    expect(res.status).toBe(200);
    const byId = new Map(res.json.visitors.map((v) => [v.id, v]));
    expect(byId.get(atrasado.id)).toEqual({
      id: atrasado.id,
      stage_id: primeira!.id,
      full_name: atrasado.fullName,
      phone: '2133334444',
      responsible_id: a.acolhedor.id,
      responsible_name: a.acolhedor.name,
      tags: [
        { id: casal.id, name: 'casal', color: 'pink' },
        { id: a.tag.id, name: a.tag.name, color: a.tag.color },
      ],
      stage_entered_at: new Date(now - 5 * DAY_MS).toISOString(),
      days_in_stage: 5,
      overdue: true,
    });
    expect(byId.get(emDia.id)).toMatchObject({ days_in_stage: 3, overdue: false, responsible_id: null, tags: [] });
    expect(byId.get(concluido.id)).toMatchObject({ days_in_stage: 30, overdue: false });
    // Ordem: quem entrou na etapa há mais tempo primeiro
    expect(res.json.visitors.slice(0, 2).map((v) => v.id)).toEqual([concluido.id, atrasado.id]);
  });

  it('workflow arquivado continua legível; outra organização ou id malformado: 404', async () => {
    const a = await seed();
    const outra = await seedOrg(t().admin);
    const arquivado = await createWorkflow(t().admin, { org: a.org, archived: true });
    await createVisitor(t().admin, { workflow: arquivado, responsible: a.acolhedor });

    const res = await board(a.acolhedorSession, arquivado.id);
    expect(res.status).toBe(200);
    expect(res.json.workflow.archived_at).toEqual(expect.any(String));
    expect(res.json.visitors).toHaveLength(1);
    for (const id of [outra.workflow.id, 'nao-e-uuid']) {
      const other = await board(a.gestorSession, id);
      expect(other.status).toBe(404);
      expect(other.json).toEqual({ error: 'Não encontrado' });
    }
  });
});
