// Tag do catálogo como a API devolve (`{ id, name, color }`, api/src/routes/tags.ts) e funções de apoio
// da página `/tags`.
import { COLORS, type Color } from '@visitantes/shared/validation';
import { ApiError, MESSAGES } from '../../api-client';

export type Tag = { id: string; name: string; color: Color };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isColor(value: unknown): value is Color {
  return typeof value === 'string' && (COLORS as readonly string[]).includes(value);
}

/** Confere uma tag do corpo da API. Cor fora da paleta aparece em cinza, em vez de quebrar a tela. */
export function parseTag(data: unknown): Tag {
  if (isRecord(data)) {
    const { id, name, color } = data;
    if (typeof id === 'string' && id !== '' && typeof name === 'string') {
      return { id, name, color: isColor(color) ? color : 'slate' };
    }
  }
  throw new ApiError(200, MESSAGES.invalidResponse);
}

/** Corpo de `GET /api/tags`. */
export function parseTagList(data: unknown): Tag[] {
  if (isRecord(data) && Array.isArray(data['tags'])) return data['tags'].map(parseTag);
  throw new ApiError(200, MESSAGES.invalidResponse);
}

/** Corpo de `POST /api/tags` e `PATCH /api/tags/:id`: `{ tag }`. */
export function parseTagReply(data: unknown): Tag {
  if (isRecord(data)) return parseTag(data['tag']);
  throw new ApiError(200, MESSAGES.invalidResponse);
}

const byName = new Intl.Collator('pt-BR', { sensitivity: 'base' });

/** Ordem por nome, sem diferença de maiúsculas e acentos (a API ordena por `name_key`). */
export function sortTags(tags: readonly Tag[]): Tag[] {
  return [...tags].sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Troca a tag de mesmo id, ou acrescenta, e mantém a ordem por nome. */
export function upsertTag(tags: readonly Tag[], tag: Tag): Tag[] {
  return sortTags([...tags.filter((t) => t.id !== tag.id), tag]);
}

export function tagPath(id: string): string {
  return `/api/tags/${encodeURIComponent(id)}`;
}
