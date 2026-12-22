// SQL das tabelas `tags` e `visitor_tags` usado pelo catálogo de tags (Req. 8.1–8.4).
//
// Toda consulta filtra `organization_id` (Req. 2.3): uma tag de outra organização não é encontrada.
// O nome é único por organização pela UNIQUE (organization_id, name_key) da tabela. Quem grava
// calcula `name_key` com `nameKey` do `shared`, e uma repetição cai no 23505, que errors.ts traduz
// em 409 "Já existe um workflow, etapa ou tag com este nome" (Req. 8.2).
//
// A exclusão em lotes (`deleteTagLinks`, `hasTagLinks` e `deleteTagRow`) é orquestrada por
// routes/tags.ts (`deleteTagInBatches`), uma transação por lote.
import type { SqlClient } from '../db/client.ts';

/** Tag como a API devolve. */
export type Tag = { id: string; name: string; color: string };

type TagRow = { id: string; name: string; color: string };

const toTag = (row: TagRow): Tag => ({ id: row.id, name: row.name, color: row.color });

const SELECT_ALL = `SELECT id, name, color FROM tags WHERE organization_id = $1 ORDER BY name_key, id`;

const SELECT_ONE = `SELECT id, name, color FROM tags WHERE id = $1 AND organization_id = $2`;

const INSERT = `INSERT INTO tags (organization_id, name, name_key, color) VALUES ($1, $2, $3, $4)
  RETURNING id, name, color`;

// `$3` e `$4` nulos mantêm o nome; `$5` nulo mantém a cor.
const UPDATE = `UPDATE tags
  SET name = COALESCE($3, name), name_key = COALESCE($4, name_key), color = COALESCE($5, color)
  WHERE id = $1 AND organization_id = $2
  RETURNING id, name, color`;

// O DELETE do Postgres não tem LIMIT: o lote sai de uma subconsulta pela chave primária
// (visitor_id, tag_id). O mesmo formato já rodou no DSQL real (db/validate-dsql.ts, `batchDelete`).
const DELETE_LINKS = `DELETE FROM visitor_tags
  WHERE (visitor_id, tag_id) IN (
    SELECT visitor_id, tag_id FROM visitor_tags WHERE tag_id = $1 AND organization_id = $2 LIMIT $3)`;

const HAS_LINKS = `SELECT 1 FROM visitor_tags WHERE tag_id = $1 AND organization_id = $2 LIMIT 1`;

const DELETE_TAG = `DELETE FROM tags WHERE id = $1 AND organization_id = $2`;

const SELECT_FOR_TAGGING = `SELECT id FROM tags WHERE organization_id = $1 AND id = ANY($2::uuid[]) FOR KEY SHARE`;

export type TagTarget = { orgId: string; tagId: string };

/** Catálogo da organização, em ordem de `name_key` (e de id, para empates impossíveis pela UNIQUE). */
export async function listTags(sql: SqlClient, orgId: string): Promise<Tag[]> {
  const { rows } = await sql.query<TagRow>(SELECT_ALL, [orgId]);
  return rows.map(toTag);
}

/** A tag, se ela existe e é da organização; senão `null`. */
export async function findTag(sql: SqlClient, target: TagTarget): Promise<Tag | null> {
  const { rows } = await sql.query<TagRow>(SELECT_ONE, [target.tagId, target.orgId]);
  const row = rows[0];
  return row === undefined ? null : toTag(row);
}

/**
 * Grava a tag. `name` já vem limpo pelo esquema (`tagCreateSchema`) e `nameKey` é `nameKey(name)`.
 * Nome repetido na organização: 23505.
 */
export async function insertTag(
  sql: SqlClient,
  input: { orgId: string; name: string; nameKey: string; color: string },
): Promise<Tag> {
  const { rows } = await sql.query<TagRow>(INSERT, [input.orgId, input.name, input.nameKey, input.color]);
  const row = rows[0];
  if (row === undefined) throw new Error('tags: INSERT não devolveu a linha');
  return toTag(row);
}

/**
 * Renomeia e/ou muda a cor. Campos ausentes ficam como estão. `null` se a tag não existe na
 * organização. Nome repetido na organização: 23505.
 */
export async function updateTag(
  sql: SqlClient,
  input: TagTarget & { name?: { name: string; nameKey: string }; color?: string },
): Promise<Tag | null> {
  const { rows } = await sql.query<TagRow>(UPDATE, [
    input.tagId,
    input.orgId,
    input.name?.name ?? null,
    input.name?.nameKey ?? null,
    input.color ?? null,
  ]);
  const row = rows[0];
  return row === undefined ? null : toTag(row);
}

/** Apaga até `limit` vínculos da tag com visitantes. Devolve quantos apagou. */
export async function deleteTagLinks(sql: SqlClient, input: TagTarget & { limit: number }): Promise<number> {
  const result = await sql.query(DELETE_LINKS, [input.tagId, input.orgId, input.limit]);
  return result.rowCount ?? 0;
}

/** `true` se ainda há algum visitante com a tag. */
export async function hasTagLinks(sql: SqlClient, target: TagTarget): Promise<boolean> {
  const { rows } = await sql.query(HAS_LINKS, [target.tagId, target.orgId]);
  return rows.length > 0;
}

/** Apaga a linha da tag. `false` se ela já não existia. Os vínculos devem ter saído antes. */
export async function deleteTagRow(sql: SqlClient, target: TagTarget): Promise<boolean> {
  const result = await sql.query(DELETE_TAG, [target.tagId, target.orgId]);
  return (result.rowCount ?? 0) > 0;
}

/**
 * Ids, entre `tagIds`, das tags que existem na organização, lidos com `FOR KEY SHARE`. É a leitura
 * que quem aplica tags a visitantes (edição do visitante, importação) deve fazer na mesma transação
 * que grava em `visitor_tags`.
 *
 * No DSQL, `FOR KEY SHARE` não trava: ele faz a transação conflitar no COMMIT (40001, OC000) com
 * outra que apague a linha da tag. Assim uma tag nunca é aplicada no instante em que a última
 * transação de `deleteTagInBatches` a apaga: quem confirmar por último é repetida pelo `withTx` e
 * vê o estado novo (a exclusão leva o vínculo novo junto, ou a aplicação não encontra mais a tag).
 * Mudar só a cor não conflita; renomear conflita, porque `name_key` é coluna de chave.
 */
export async function findTagIdsForTagging(sql: SqlClient, input: { orgId: string; tagIds: readonly string[] }): Promise<string[]> {
  if (input.tagIds.length === 0) return [];
  const { rows } = await sql.query<{ id: string }>(SELECT_FOR_TAGGING, [input.orgId, [...input.tagIds]]);
  return rows.map((r) => r.id);
}
