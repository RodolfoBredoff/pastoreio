// Catálogo de tags da organização (design, "Endpoints"; Req. 8.1, 8.2, 8.3, 8.4, 8.7).
//
// Rotas e respostas (a tag sai sempre como `{ id, name, color }`):
// - `GET /api/tags` (Gestor e Acolhedor, que usa as tags para etiquetar visitantes e filtrar o quadro)
//   → 200 `{ tags: Tag[] }`, em ordem de `name_key`.
// - `POST /api/tags` `{name, color}` (Gestor) → 201 `{ tag }`.
// - `PATCH /api/tags/:id` `{name?, color?}` (Gestor) → 200 `{ tag }`. O portal mostra o nome e a cor
//   novos em todo visitante com a tag, porque `visitor_tags` guarda só o id (Req. 8.3).
// - `DELETE /api/tags/:id` (Gestor) → 204. Tira a tag de todos os visitantes e do catálogo (Req. 8.4).
//
// Ordem das checagens, a da matriz de permissões (`authorize`, `tag.manage`):
// - id malformado, tag inexistente ou de outra organização → 404 "Não encontrado" (Req. 2.4);
// - Acolhedor em POST, PATCH ou DELETE → 403 (Req. 8.7). A permissão vem antes da validação do
//   corpo: um Acolhedor recebe 403 mesmo com corpo inválido;
// - corpo inválido → 422 com a mensagem do campo (`tagCreateSchema`, `tagUpdateSchema`): nome vazio
//   ou com mais de 40 caracteres, cor fora da paleta `COLORS`, PATCH sem nenhum campo;
// - nome repetido na organização, sem diferença de maiúsculas e espaços (`name_key`) → 409 pela
//   UNIQUE (organization_id, name_key) (Req. 8.2). Renomear a tag para o próprio nome com outra
//   grafia ("jovem" → "Jovem") é aceito.
//
// Exclusão (`deleteTagInBatches`), por causa do limite de 3.000 linhas alteradas por transação do
// DSQL:
// - cada transação apaga até `batchSize - 1` vínculos de `visitor_tags` (padrão 2.900, ou seja 2.899
//   vínculos). Se depois disso não sobrar vínculo, a mesma transação apaga a linha da tag, somando no
//   máximo `batchSize` linhas. Senão ela confirma só os vínculos e a próxima continua;
// - a tag só sai na última transação. Uma exclusão interrompida (timeout da Lambda, 503 depois de
//   três conflitos) deixa a tag no catálogo com menos visitantes, um estado coerente. Repetir o
//   DELETE continua de onde parou;
// - tag aplicada a um visitante durante a exclusão: quem aplica lê a tag com `FOR KEY SHARE`
//   (`findTagIdsForTagging` de repos/tags.ts), o que conflita no COMMIT com o DELETE da tag. Se a
//   aplicação confirmar antes, a última transação da exclusão falha com 40001 e o `withTx` a repete
//   com um snapshot novo, que já vê o vínculo novo: ele sai junto com a tag ou, se não couber, o laço
//   continua. Se a exclusão confirmar antes, a aplicação é repetida e não encontra mais a tag.
//   Vínculos aplicados nas transações anteriores à última são apagados pelas seguintes.
import { nameKey } from '@visitantes/shared/names';
import { authorize } from '@visitantes/shared/policy';
import { idSchema, parseInput, tagCreateSchema, tagUpdateSchema } from '@visitantes/shared/validation';
import type { AuthSession } from '../auth/session.ts';
import { getDb, type Db } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { assertAllowed, httpError, parseOrThrow } from '../errors.ts';
import { json, noContent } from '../http.ts';
import {
  deleteTagLinks,
  deleteTagRow,
  findTag,
  hasTagLinks,
  insertTag,
  listTags,
  updateTag,
  type TagTarget,
} from '../repos/tags.ts';
import type { RouteContext, RouteHandler } from '../router.ts';

/** Linhas alteradas por transação na exclusão: abaixo das 3.000 do DSQL (design, "Limites por transação"). */
export const TAG_DELETE_BATCH_ROWS = 2_900;

/**
 * Sessão da rota autenticada. O pipeline já garante que existe. (Importar `requireSession` de
 * router.ts criaria um ciclo entre router.ts e este arquivo.)
 */
function sessionOf(ctx: RouteContext): AuthSession {
  if (ctx.auth === null) throw httpError.unauthorized();
  return ctx.auth;
}

/** Id da tag no caminho. Malformado: o mesmo 404 de uma tag inexistente. */
function tagIdOf(ctx: RouteContext): string {
  const parsed = parseInput(idSchema, ctx.params['id']);
  if (!parsed.ok) throw httpError.notFound();
  return parsed.data;
}

/** `GET /api/tags`: catálogo da organização, para qualquer perfil. */
export const listTagsRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const tags = await withTx(getDb(), (tx) => listTags(tx, actor.orgId));
  return json(200, { tags });
};

/** `POST /api/tags` (Gestor): `{name, color}`. */
export const createTagRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  assertAllowed(authorize(actor, 'tag.manage', { orgId: actor.orgId }));
  const input = parseOrThrow(tagCreateSchema, ctx.body);
  const tag = await withTx(getDb(), (tx) =>
    insertTag(tx, { orgId: actor.orgId, name: input.name, nameKey: nameKey(input.name), color: input.color }),
  );
  return json(201, { tag });
};

/** `PATCH /api/tags/:id` (Gestor): `{name?, color?}`. */
export const updateTagRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const target: TagTarget = { orgId: actor.orgId, tagId: tagIdOf(ctx) };
  const tag = await withTx(getDb(), async (tx) => {
    if ((await findTag(tx, target)) === null) throw httpError.notFound();
    assertAllowed(authorize(actor, 'tag.manage', { orgId: target.orgId }));
    const input = parseOrThrow(tagUpdateSchema, ctx.body);
    const updated = await updateTag(tx, {
      ...target,
      ...(input.name === undefined ? {} : { name: { name: input.name, nameKey: nameKey(input.name) } }),
      ...(input.color === undefined ? {} : { color: input.color }),
    });
    if (updated === null) throw httpError.notFound();
    return updated;
  });
  return json(200, { tag });
};

/** Tamanho do lote: inteiro de 2 (um vínculo e a tag) a `TAG_DELETE_BATCH_ROWS`. */
function checkBatchSize(batchSize: number = TAG_DELETE_BATCH_ROWS): number {
  if (!Number.isInteger(batchSize) || batchSize < 2 || batchSize > TAG_DELETE_BATCH_ROWS) {
    throw new RangeError(`batchSize deve ser um inteiro de 2 a ${TAG_DELETE_BATCH_ROWS}`);
  }
  return batchSize;
}

export type TagDeletion = {
  /** Vínculos de `visitor_tags` apagados nesta chamada. */
  links: number;
  /** Transações confirmadas (a última apagou a tag, se ela ainda existia). */
  transactions: number;
  /** `false` se outra requisição apagou a tag no meio do caminho. */
  tagDeleted: boolean;
};

/**
 * Apaga os vínculos da tag em lotes e, por último, a tag (ver o cabeçalho). Cada lote é um `withTx`
 * próprio e altera no máximo `batchSize` linhas. Não confere permissão: a rota faz isso antes.
 */
export async function deleteTagInBatches(
  db: Db,
  target: TagTarget,
  options: { batchSize?: number } = {},
): Promise<TagDeletion> {
  const batchSize = checkBatchSize(options.batchSize);
  // Uma linha fica reservada para a própria tag, na última transação.
  const linksPerTx = batchSize - 1;
  let links = 0;
  let transactions = 0;
  for (;;) {
    const step = await withTx(db, async (tx) => {
      const removed = await deleteTagLinks(tx, { ...target, limit: linksPerTx });
      // Lote incompleto: não sobrou vínculo visível neste snapshot.
      if (removed === linksPerTx && (await hasTagLinks(tx, target))) return { removed, done: false, tagDeleted: false };
      return { removed, done: true, tagDeleted: await deleteTagRow(tx, target) };
    });
    links += step.removed;
    transactions += 1;
    if (step.done) return { links, transactions, tagDeleted: step.tagDeleted };
  }
}

/** `DELETE /api/tags/:id` (Gestor). `batchSize` só muda nos testes. */
export function createDeleteTagRoute(options: { batchSize?: number } = {}): RouteHandler {
  const batchSize = checkBatchSize(options.batchSize);
  return async (ctx) => {
    const { actor } = sessionOf(ctx);
    const target: TagTarget = { orgId: actor.orgId, tagId: tagIdOf(ctx) };
    const db = getDb();
    const tag = await withTx(db, (tx) => findTag(tx, target));
    if (tag === null) throw httpError.notFound();
    assertAllowed(authorize(actor, 'tag.manage', { orgId: target.orgId }));
    await deleteTagInBatches(db, target, { batchSize });
    return noContent();
  };
}

export const deleteTagRoute: RouteHandler = createDeleteTagRoute();
