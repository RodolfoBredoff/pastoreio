// Movimentação de um visitante entre etapas (design, "Endpoints", "Matriz de permissões" e "Data
// Models"; Req. 9.3, 9.5, 10.5, 10.7, 2.4).
//
// `POST /api/visitors/:id/move` `{ stage_id }` (`visitorMoveSchema` do `shared`) → 200
// `{ visitor: VisitorJson }` (routes/visitors.ts), o mesmo formato do POST e do PATCH de visitantes.
// O `VisitorJson` é o `CardJson` do quadro mais o cadastro, então o portal usa a resposta tanto para
// confirmar a movimentação otimista no quadro (os campos do card ficam iguais aos do próximo
// `GET /board` no mesmo instante) quanto para atualizar o seletor de etapa do detalhe (Req. 10.4).
//
// Ordem das checagens, numa transação só (`withTx`):
// 1. id malformado, inexistente, de outra organização ou com `visible = false` → 404 (Req. 2.4);
// 2. `authorize(ator, 'visitor.move', visitante)`: o Gestor move qualquer visitante da organização; o
//    Acolhedor só os que têm ele como Responsável, e nos outros recebe 404 (Req. 9.3, 9.5);
// 3. corpo inválido (sem `stage_id` ou id malformado) → 422 com `field: 'stage_id'`;
// 4. `stage_id` igual à etapa atual → 200 com o visitante como está: nenhuma linha muda, nenhum
//    evento, `stage_entered_at` e `updated_at` ficam como estavam (Req. 10.7);
// 5. destino que não é etapa do workflow do visitante (outro workflow, outra organização ou
//    inexistente) → 422 "Etapa de destino inválida" com `field: 'stage_id'`;
// 6. grava a movimentação com `moveVisitorToStage` (repos/workflows.ts), a mesma gravação da exclusão
//    de etapa com `move_to` (routes/stages.ts), então as duas fazem linhas iguais:
//    - `visitors`: `stage_id` = destino, `stage_entered_at = updated_at = now` (Req. 10.5);
//    - `visitor_events`: `type = 'moved'`, `origin = 'manual'`, `from_stage_id`, `to_stage_id`,
//      `from_stage_name`, `to_stage_name`, `from_position`, `to_position`, `to_kind` do destino,
//      `movement_status = movementStatus(origem, destino)` ('avancou', 'retrocedeu', 'concluiu' ou
//      'encerrou', Property 15), `from_stage_entered_at` com a data de entrada anterior, `actor_id`,
//      `actor_name` e `created_at = now`.
// `now` é o início da requisição (`ctx.now`), o mesmo em todas as tentativas do `withTx`.
//
// Workflow arquivado: a movimentação é aceita. A Req. 5.12 só proíbe visitantes novos no workflow
// arquivado e manda manter os dados; o quadro dele continua legível (routes/board.ts) e a edição do
// cadastro e das etapas também continua aceita.
//
// Concorrência no DSQL (conflito otimista, 40001 no COMMIT e nova tentativa do `withTx` com um
// snapshot novo):
// - duas movimentações do mesmo visitante gravam a mesma linha de `visitors`: a segunda repete e lê a
//   etapa nova. Se o destino dela for a etapa onde o visitante já chegou (clique ou arraste repetido),
//   cai no passo 4 e não grava um segundo evento; se for outra, o evento sai com a origem e o
//   `from_stage_entered_at` certos;
// - a exclusão de etapa com `move_to` (routes/stages.ts) também grava a linha do visitante que está
//   na etapa excluída, e a edição (PATCH) e a exclusão do visitante gravam ou apagam a mesma linha:
//   todas conflitam com esta rota. Depois da nova tentativa, visitante apagado dá 404 e Responsável
//   trocado pode dar 404 ao Acolhedor;
// - o destino é lido com `FOR KEY SHARE` (`findStageForKeyShare`): se a exclusão do destino confirmar
//   antes, esta transação recebe 40001 e, na nova tentativa, responde 422. Se esta confirmar antes,
//   a exclusão é que conflita pela chave estrangeira `visitors.stage_id` (conferido no DSQL pela
//   tarefa 2.2), e a nova tentativa dela leva o visitante para o `move_to`. Renomear o destino muda
//   `name_key` (coluna da UNIQUE) e também conflita, então `to_stage_name` sai com o nome novo;
// - reordenar etapas ou mudar o tipo de uma etapa só altera colunas comuns e não conflita: o evento
//   guarda posições e tipo do snapshot da transação, como se a movimentação tivesse vindo antes;
// - com relógios ou confirmações fora de ordem, o `created_at` de uma movimentação repetida pode
//   ficar alguns milissegundos antes do `from_stage_entered_at` dela. Os relatórios veem isso como
//   um tempo de etapa perto de zero.
import { movementStatus } from '@visitantes/shared/movement';
import { authorize } from '@visitantes/shared/policy';
import { visitorMoveSchema } from '@visitantes/shared/validation';
import { getDb, type SqlClient } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { assertAllowed, httpError, parseOrThrow } from '../errors.ts';
import { json } from '../http.ts';
import { findVisitorDetail, findVisitorRecord, listVisitorTags, type VisitorTarget } from '../repos/visitors.ts';
import { findStage, findStageForKeyShare, moveVisitorToStage } from '../repos/workflows.ts';
import type { RouteHandler } from '../router.ts';
import { visitorJson, visitorRef, type VisitorJson } from './visitors.ts';
import { pathId, sessionOf } from './workflows.ts';

export const MOVE_MESSAGES = {
  /** A mesma mensagem do esquema para `stage_id` malformado. */
  invalidDestination: 'Etapa de destino inválida',
} as const;

/** Visitante já gravado nesta transação, no formato da resposta. */
async function loadVisitorJson(tx: SqlClient, target: VisitorTarget, now: Date): Promise<VisitorJson> {
  const detail = await findVisitorDetail(tx, target);
  if (detail === null) throw new Error('move: visitante sumiu dentro da transação');
  return visitorJson(detail, await listVisitorTags(tx, target), now);
}

/** `POST /api/visitors/:id/move` (escopo do ator): `{ stage_id }`. */
export const moveVisitorRoute: RouteHandler = async (ctx) => {
  const session = sessionOf(ctx);
  const { actor } = session;
  const target: VisitorTarget = { orgId: actor.orgId, visitorId: pathId(ctx, 'id') };
  const now = new Date(ctx.now);

  const visitor = await withTx(getDb(), async (tx) => {
    const current = await findVisitorRecord(tx, target);
    if (current === null) throw httpError.notFound();
    assertAllowed(authorize(actor, 'visitor.move', visitorRef(current)));
    const input = parseOrThrow(visitorMoveSchema, ctx.body);
    if (input.stage_id === current.stageId) return loadVisitorJson(tx, target, now);

    const workflow = { orgId: target.orgId, workflowId: current.workflowId };
    const to = await findStageForKeyShare(tx, { ...workflow, stageId: input.stage_id });
    if (to === null) throw httpError.validation(MOVE_MESSAGES.invalidDestination, 'stage_id');
    const from = await findStage(tx, { ...workflow, stageId: current.stageId });
    if (from === null) throw new Error('move: etapa atual do visitante não existe');

    const moved = await moveVisitorToStage(tx, {
      orgId: target.orgId,
      visitorId: target.visitorId,
      from,
      to,
      status: movementStatus(from, to),
      actorId: actor.userId,
      actorName: session.userName,
      now,
    });
    // Mesmo snapshot da leitura acima: não acontece. Se acontecer, desfaz a transação.
    if (!moved) throw new Error('move: o visitante saiu da etapa dentro da transação');
    return loadVisitorJson(tx, target, now);
  });
  return json(200, { visitor });
};
