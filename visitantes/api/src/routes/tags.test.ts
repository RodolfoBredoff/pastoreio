// Catálogo de tags pelo handler da Lambda, contra o PGlite com as migrations reais
// (Req. 8.1, 8.2, 8.3, 8.4, 8.7, 2.4).
//
// A exclusão em lotes é conferida com um `Db` que registra as escritas de cada transação, por cima
// do banco de teste de verdade: cada transação altera no máximo `batchSize` linhas, e a tag só sai
// na última. A interrupção é simulada com um COMMIT que falha.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { setDb, type Db, type DbConnection, type QueryResult, type Row } from '../db/client.ts';
import { ROUTES, type Route } from '../router.ts';
import { call, useApi } from '../test/call.ts';
import { createSession, createTag, createVisitor, seedOrg, type TestSession } from '../test/factories.ts';
import { createDeleteTagRoute, deleteTagInBatches } from './tags.ts';
import { findTagIdsForTagging } from '../repos/tags.ts';
import { withTx } from '../db/retry.ts';

const t = useApi();

type TagBody = { id: string; name: string; color: string };
const DUPLICATE = { error: 'Já existe um workflow, etapa ou tag com este nome' };
const FORBIDDEN = { error: 'Você não tem permissão para executar esta ação.' };
const NOT_FOUND = { error: 'Não encontrado' };

async function seed() {
  const a = await seedOrg(t().admin);
  const gestorSession = await createSession(t().admin, a.gestor);
  const acolhedorSession = await createSession(t().admin, a.acolhedor);
  return { ...a, gestorSession, acolhedorSession };
}

async function tagRow(id: string) {
  const { rows } = await t().admin.query<{ organization_id: string; name: string; name_key: string; color: string }>(
    'SELECT organization_id, name, name_key, color FROM tags WHERE id = $1',
    [id],
  );
  return rows[0] ?? null;
}

async function linkCount(tagId: string): Promise<number> {
  const { rows } = await t().admin.query<{ n: number }>('SELECT count(*)::int AS n FROM visitor_tags WHERE tag_id = $1', [tagId]);
  return rows[0]?.n ?? 0;
}

const post = (session: TestSession, body: unknown) => call<{ tag: TagBody }>('POST', '/api/tags', { session, body });
const patch = (session: TestSession, id: string, body: unknown) =>
  call<{ tag: TagBody }>('PATCH', `/api/tags/${id}`, { session, body });
const del = (session: TestSession, id: string, routes?: readonly Route[]) =>
  call('DELETE', `/api/tags/${id}`, { session, ...(routes ? { deps: { routes } } : {}) });

/** `ROUTES` com o DELETE de tags usando lotes de `batchSize` linhas. */
function routesWithBatch(batchSize: number): Route[] {
  return ROUTES.map((route) =>
    route.method === 'DELETE' && route.path === '/api/tags/:id'
      ? { ...route, handler: createDeleteTagRoute({ batchSize }) }
      : route,
  );
}

type Write = { table: string; rows: number };
type TxLog = { writes: Write[]; committed: boolean };

/**
 * `Db` que repassa tudo ao banco de teste e registra, por transação, as linhas alteradas por tabela.
 * Escritas fora de transação (a sessão atualiza `last_seen_at` assim) vão para `outside`.
 * Com `failCommit`, o COMMIT de número `failCommit` (1, 2, ...) falha sem ser enviado.
 */
function recordingDb(inner: Db, options: { failCommit?: number } = {}): { db: Db; txs: TxLog[]; outside: Write[] } {
  const txs: TxLog[] = [];
  const outside: Write[] = [];
  let commits = 0;
  const db: Db = {
    async connect(): Promise<DbConnection> {
      const conn = await inner.connect();
      let current: TxLog | null = null;
      return {
        async query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
          if (text === 'COMMIT' && ++commits === options.failCommit) throw new Error('falha simulada no COMMIT');
          const result = await conn.query<R>(text, params);
          if (text === 'BEGIN') {
            current = { writes: [], committed: false };
            txs.push(current);
          } else if (text === 'COMMIT' && current !== null) {
            current.committed = true;
            current = null;
          } else if (text === 'ROLLBACK') {
            current = null;
          } else {
            const table = /^\s*(?:DELETE\s+FROM|INSERT\s+INTO|UPDATE)\s+(\w+)/i.exec(text)?.[1];
            if (table !== undefined) (current?.writes ?? outside).push({ table, rows: result.rowCount ?? 0 });
          }
          return result;
        },
        release: (destroy?: boolean) => conn.release(destroy),
      };
    },
  };
  return { db, txs, outside };
}

const rowsOf = (tx: TxLog) => tx.writes.reduce((sum, w) => sum + w.rows, 0);

describe('GET /api/tags', () => {
  it('lista o catálogo da organização para o Gestor e para o Acolhedor, em ordem de nome', async () => {
    const a = await seed();
    const pascoa = await createTag(t().admin, { org: a.org, name: 'Páscoa', color: 'green' });
    const casal = await createTag(t().admin, { org: a.org, name: 'casal', color: 'pink' });
    await seedOrg(t().admin); // outra organização, com a própria tag

    const expected = [
      { id: casal.id, name: 'casal', color: 'pink' },
      { id: pascoa.id, name: 'Páscoa', color: 'green' },
      { id: a.tag.id, name: a.tag.name, color: a.tag.color },
    ];
    for (const session of [a.gestorSession, a.acolhedorSession]) {
      const res = await call<{ tags: TagBody[] }>('GET', '/api/tags', { session });
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ tags: expected });
    }
  });
});

describe('POST /api/tags', () => {
  it('cria a tag com o nome limpo e a cor da paleta', async () => {
    const a = await seed();
    const res = await post(a.gestorSession, { name: '  Evento   de Páscoa ', color: 'green' });
    expect(res.status).toBe(201);
    expect(res.json.tag).toEqual({ id: expect.any(String), name: 'Evento de Páscoa', color: 'green' });
    expect(await tagRow(res.json.tag.id)).toEqual({
      organization_id: a.org.id,
      name: 'Evento de Páscoa',
      name_key: 'evento de páscoa',
      color: 'green',
    });
  });

  it('recusa nome repetido com outra grafia (409), mas aceita o mesmo nome em outra organização', async () => {
    const a = await seed();
    const b = await seed();
    await createTag(t().admin, { org: a.org, name: 'Jovem' });

    const dup = await post(a.gestorSession, { name: '  JOVEM ', color: 'blue' });
    expect(dup.status).toBe(409);
    expect(dup.json).toEqual(DUPLICATE);
    const { rows } = await t().admin.query('SELECT id FROM tags WHERE organization_id = $1 AND name_key = $2', [a.org.id, 'jovem']);
    expect(rows).toHaveLength(1);

    const other = await post(b.gestorSession, { name: 'jovem', color: 'blue' });
    expect(other.status).toBe(201);
  });

  it('valida o nome e a cor (422)', async () => {
    const a = await seed();
    expect((await post(a.gestorSession, { name: 'Jovem', color: 'turquesa' })).json).toEqual({ error: 'Cor inválida', field: 'color' });
    const noName = await post(a.gestorSession, { name: '   ', color: 'blue' });
    expect(noName.status).toBe(422);
    expect(noName.json).toEqual({ error: 'Informe o nome da tag', field: 'name' });
  });
});

describe('PATCH /api/tags/:id', () => {
  it('renomeia sem tirar a tag dos visitantes; outra grafia do próprio nome é aceita e o nome de outra tag dá 409', async () => {
    const a = await seed();
    const casal = await createTag(t().admin, { org: a.org, name: 'Casal' });

    const res = await patch(a.gestorSession, a.tag.id, { name: ' Jovens   adultos ' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ tag: { id: a.tag.id, name: 'Jovens adultos', color: a.tag.color } });
    expect(await tagRow(a.tag.id)).toMatchObject({ name: 'Jovens adultos', name_key: 'jovens adultos' });
    const links = await t().admin.query('SELECT 1 FROM visitor_tags WHERE visitor_id = $1 AND tag_id = $2', [a.visitor.id, a.tag.id]);
    expect(links.rows).toHaveLength(1);

    expect((await patch(a.gestorSession, a.tag.id, { name: 'JOVENS ADULTOS' })).status).toBe(200);
    const dup = await patch(a.gestorSession, a.tag.id, { name: 'casal' });
    expect(dup.status).toBe(409);
    expect(dup.json).toEqual(DUPLICATE);
    expect(await tagRow(a.tag.id)).toMatchObject({ name: 'JOVENS ADULTOS' });
    expect(await tagRow(casal.id)).toMatchObject({ name: 'Casal' });
  });

  it('muda a cor e mantém o nome; cor fora da paleta ou corpo vazio dão 422 e nada muda', async () => {
    const a = await seed();
    const res = await patch(a.gestorSession, a.tag.id, { color: 'red' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ tag: { id: a.tag.id, name: a.tag.name, color: 'red' } });

    const invalid = await patch(a.gestorSession, a.tag.id, { color: 'cyan' });
    expect(invalid.status).toBe(422);
    expect(invalid.json).toEqual({ error: 'Cor inválida', field: 'color' });
    const empty = await patch(a.gestorSession, a.tag.id, {});
    expect(empty.status).toBe(422);
    expect(empty.json).toEqual({ error: 'Nenhuma alteração foi enviada.' });
    expect(await tagRow(a.tag.id)).toMatchObject({ name: a.tag.name, color: 'red' });
  });
});

describe('DELETE /api/tags/:id', () => {
  it('apaga os vínculos em vários lotes de até batchSize linhas e por último a tag, sem tocar nas outras', async () => {
    const a = await seed();
    const b = await seed();
    const keep = await createTag(t().admin, { org: a.org, name: 'Fica' });
    for (let i = 0; i < 7; i++) {
      await createVisitor(t().admin, { workflow: a.workflow, tags: i % 2 === 0 ? [a.tag, keep] : [a.tag] });
    }
    expect(await linkCount(a.tag.id)).toBe(8); // 7 mais o visitante do seedOrg

    const recorder = recordingDb(t().db);
    setDb(recorder.db);
    try {
      const res = await del(a.gestorSession, a.tag.id, routesWithBatch(3));
      expect(res.status).toBe(204);
      expect(res.body).toBe('');
    } finally {
      setDb(t().db);
    }

    // Transações que apagaram algo: 8 vínculos em lotes de 2 (uma linha fica para a tag)
    expect(recorder.outside.filter((w) => w.table === 'visitor_tags' || w.table === 'tags')).toEqual([]);
    const deleting = recorder.txs.filter((tx) => tx.writes.some((w) => w.table === 'visitor_tags' || w.table === 'tags'));
    expect(deleting.every((tx) => tx.committed)).toBe(true);
    expect(deleting.map(rowsOf)).toEqual([2, 2, 2, 3]);
    expect(deleting.map((tx) => tx.writes.some((w) => w.table === 'tags' && w.rows > 0))).toEqual([false, false, false, true]);

    expect(await tagRow(a.tag.id)).toBeNull();
    expect(await linkCount(a.tag.id)).toBe(0);
    expect(await linkCount(keep.id)).toBe(4);
    expect(await linkCount(b.tag.id)).toBe(1);
    const visitors = await t().admin.query('SELECT id FROM visitors WHERE organization_id = $1', [a.org.id]);
    expect(visitors.rows).toHaveLength(8);
    const list = await call<{ tags: TagBody[] }>('GET', '/api/tags', { session: a.gestorSession });
    expect(list.json.tags.map((tag) => tag.id)).toEqual([keep.id]);

    expect((await del(a.gestorSession, a.tag.id)).status).toBe(404);
  });

  it('uma exclusão interrompida deixa a tag com menos vínculos, e repetir o DELETE termina o trabalho', async () => {
    const a = await seed();
    for (let i = 0; i < 6; i++) await createVisitor(t().admin, { workflow: a.workflow, tags: [a.tag] });
    expect(await linkCount(a.tag.id)).toBe(7);

    const faulty = recordingDb(t().db, { failCommit: 2 });
    await expect(
      deleteTagInBatches(faulty.db, { orgId: a.org.id, tagId: a.tag.id }, { batchSize: 3 }),
    ).rejects.toThrow('falha simulada no COMMIT');
    // Só o primeiro lote foi confirmado: a tag continua no catálogo, com 2 vínculos a menos
    expect(await tagRow(a.tag.id)).not.toBeNull();
    expect(await linkCount(a.tag.id)).toBe(5);

    expect((await del(a.gestorSession, a.tag.id)).status).toBe(204);
    expect(await tagRow(a.tag.id)).toBeNull();
    expect(await linkCount(a.tag.id)).toBe(0);
  });

  it('com o lote padrão, apaga tudo numa transação só', async () => {
    const a = await seed();
    const result = await deleteTagInBatches(t().db, { orgId: a.org.id, tagId: a.tag.id });
    expect(result).toEqual({ links: 1, transactions: 1, tagDeleted: true });
    expect(() => createDeleteTagRoute({ batchSize: 1 })).toThrow(RangeError);
    expect(() => createDeleteTagRoute({ batchSize: 2_901 })).toThrow(RangeError);
  });
});

describe('permissões e isolamento', () => {
  it('o Acolhedor recebe 403 ao criar, renomear, mudar a cor e excluir, e nada muda', async () => {
    const a = await seed();
    const s = a.acolhedorSession;
    for (const res of [
      await post(s, { name: 'Nova', color: 'blue' }),
      await post(s, { name: '', color: 'nenhuma' }),
      await patch(s, a.tag.id, { name: 'Outro nome' }),
      await patch(s, a.tag.id, { color: 'red' }),
      await del(s, a.tag.id),
    ]) {
      expect(res.status).toBe(403);
      expect(res.json).toEqual(FORBIDDEN);
    }
    const { rows } = await t().admin.query('SELECT name, color FROM tags WHERE organization_id = $1', [a.org.id]);
    expect(rows).toEqual([{ name: a.tag.name, color: a.tag.color }]);
    expect(await linkCount(a.tag.id)).toBe(1);
  });

  it('tag de outra organização, inexistente ou com id malformado responde 404, para os dois perfis', async () => {
    const a = await seed();
    const b = await seed();
    for (const session of [a.gestorSession, a.acolhedorSession]) {
      for (const id of [b.tag.id, randomUUID(), 'nao-e-uuid']) {
        for (const res of [await patch(session, id, { name: 'Invasão' }), await del(session, id)]) {
          expect(res.status).toBe(404);
          expect(res.json).toEqual(NOT_FOUND);
        }
      }
    }
    expect(await tagRow(b.tag.id)).toMatchObject({ name: b.tag.name, color: b.tag.color });
    expect(await linkCount(b.tag.id)).toBe(1);
  });
});

describe('findTagIdsForTagging', () => {
  it('devolve só as tags pedidas que existem na organização', async () => {
    const a = await seed();
    const b = await seed();
    const ids = await withTx(t().db, (tx) =>
      findTagIdsForTagging(tx, { orgId: a.org.id, tagIds: [a.tag.id, b.tag.id, randomUUID()] }),
    );
    expect(ids).toEqual([a.tag.id]);
  });
});
