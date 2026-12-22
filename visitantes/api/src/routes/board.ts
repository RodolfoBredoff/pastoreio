// Quadro de um workflow (design, "Endpoints"; Req. 9.1, 9.2, 10.1, 10.2, 8.6).
//
// `GET /api/workflows/:id/board` (Gestor e Acolhedor) → 200
//   { workflow: { id, name, archived_at }, stages: StageJson[], visitors: CardJson[] }
// - `stages`: todas as etapas do workflow em ordem de posição (`StageJson` de routes/workflows.ts:
//   `{ id, name, position, color, expected_days, kind }`). O portal monta uma coluna por etapa e conta
//   os cards de cada uma depois dos filtros (Req. 10.1).
// - `visitors`: os visitantes publicados (`visible = true`) do workflow que o ator pode ler, no escopo
//   SQL de `visitorReadScope` (repos/visitors.ts): todos para o Gestor (Req. 9.1) e só os que têm o
//   Acolhedor como Responsável para o Acolhedor (Req. 9.2). Ordem: data de entrada na etapa e id.
//   Duas consultas para o quadro inteiro (cards e tags), sem uma consulta por card.
// - Workflow inexistente, de outra organização ou id malformado → 404. Workflow arquivado responde
//   normalmente, com `archived_at` preenchido: os dados continuam legíveis (Req. 5.12) e o cadastro
//   recusa visitante novo nele (routes/visitors.ts).
//
// `CardJson` (também é a base do `VisitorJson` do detalhe, routes/visitors.ts):
//   { id, stage_id, full_name, phone, responsible_id, responsible_name,
//     tags: [{ id, name, color }], stage_entered_at, days_in_stage, overdue }
// - `phone` só com dígitos, ou null. O link do WhatsApp fica com o portal (`whatsappLink` do
//   `shared`, Req. 7.2 e 7.3): a API não devolve link.
// - `tags` em ordem de nome, com nome e cor atuais do catálogo (Req. 8.3, 8.6).
// - `responsible_name` é o nome atual do usuário (também quando ele está desativado); null sem
//   Responsável.
// - `days_in_stage` (`daysInStage`) e `overdue` (`isOverdue`, Req. 10.8) são calculados com o instante
//   da requisição. O portal pode usar os dois direto ou recalcular com o relógio dele, porque tem
//   `stage_entered_at` e o prazo e o tipo da etapa em `stages`.
// Para os filtros do quadro (`filterBoard` do `shared`, Req. 10.9), o portal converte cada card em
// `BoardCard`: { id, fullName: full_name, responsibleId: responsible_id, tagIds: tags.map(t => t.id),
// stageEnteredAt: new Date(stage_entered_at), stage: { kind, expectedDays: expected_days } da etapa
// `stage_id` }.
import { daysInStage, isOverdue } from '@visitantes/shared/overdue';
import type { StageKind } from '@visitantes/shared/types';
import { getDb } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { httpError } from '../errors.ts';
import { json } from '../http.ts';
import type { Tag } from '../repos/tags.ts';
import { listBoardCards, listBoardTags, type BoardCardRecord } from '../repos/visitors.ts';
import { findWorkflow } from '../repos/workflows.ts';
import type { RouteHandler } from '../router.ts';
import { pathId, sessionOf, stageJson, type StageJson } from './workflows.ts';

export type TagJson = { id: string; name: string; color: string };

export type CardJson = {
  id: string;
  stage_id: string;
  full_name: string;
  phone: string | null;
  responsible_id: string | null;
  responsible_name: string | null;
  tags: TagJson[];
  /** ISO 8601 */
  stage_entered_at: string;
  days_in_stage: number;
  overdue: boolean;
};

export type BoardJson = {
  workflow: { id: string; name: string; archived_at: string | null };
  stages: StageJson[];
  visitors: CardJson[];
};

/** Prazo e tipo da etapa, para `overdue`. */
export type StageRule = { kind: StageKind; expectedDays: number | null };

/** Card do quadro. Sem a etapa (não acontece: a etapa é do mesmo workflow), `overdue` fica falso. */
export function cardJson(card: BoardCardRecord, tags: readonly Tag[], stage: StageRule | undefined, now: Date): CardJson {
  return {
    id: card.id,
    stage_id: card.stageId,
    full_name: card.fullName,
    phone: card.phone,
    responsible_id: card.responsibleId,
    responsible_name: card.responsibleName,
    tags: tags.map((t) => ({ id: t.id, name: t.name, color: t.color })),
    stage_entered_at: card.stageEnteredAt.toISOString(),
    days_in_stage: daysInStage(card.stageEnteredAt, now),
    overdue: stage === undefined ? false : isOverdue(stage, card.stageEnteredAt, now),
  };
}

/** `GET /api/workflows/:id/board`: etapas e visitantes do escopo do ator. */
export const boardRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const target = { orgId: actor.orgId, workflowId: pathId(ctx, 'id') };
  const now = new Date(ctx.now);
  const board = await withTx(getDb(), async (tx) => {
    const workflow = await findWorkflow(tx, target);
    if (workflow === null) throw httpError.notFound();
    const cards = await listBoardCards(tx, actor, target.workflowId);
    const tags = await listBoardTags(tx, actor, target.workflowId);
    return { workflow, cards, tags };
  });
  const stages = new Map(board.workflow.stages.map((s) => [s.id, s]));
  const body: BoardJson = {
    workflow: {
      id: board.workflow.id,
      name: board.workflow.name,
      archived_at: board.workflow.archivedAt === null ? null : board.workflow.archivedAt.toISOString(),
    },
    stages: board.workflow.stages.map(stageJson),
    visitors: board.cards.map((card) => cardJson(card, board.tags.get(card.id) ?? [], stages.get(card.stageId), now)),
  };
  return json(200, body);
};
