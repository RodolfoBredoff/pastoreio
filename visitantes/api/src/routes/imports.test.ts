// Rotas de importação pelo handler da Lambda, contra o PGlite com as migrations reais
// (Req. 12.5–12.15, 5.12, 2.4).
//
// Os lotes rodam com `maxRowsPerTx` pequeno (rota trocada só na chamada, por `deps.routes`) e um `Db`
// que conta as linhas alteradas em cada transação confirmada. As falhas são simuladas por um `Db` que
// lança uma vez num comando escolhido, por cima do banco de teste de verdade.
import { randomUUID } from 'node:crypto';
import { IMPORT_REASONS } from '@visitantes/shared/import/classify';
import { IMPORT_LIMIT_MESSAGE, IMPORT_TAGS_LIMIT_MESSAGE } from '@visitantes/shared/import/limits';
import type { ClassifiedRow, RawRow } from '@visitantes/shared/import/types';
import { describe, expect, it } from 'vitest';
import { setDb, type Db, type DbConnection, type QueryResult, type Row } from '../db/client.ts';
import { ROUTES } from '../router.ts';
import { call, useApi } from '../test/call.ts';
import {
  createOrg,
  createSession,
  createTag,
  createUser,
  createVisitor,
  createWorkflow,
  seedOrg,
  type SeededOrg,
  type TestSession,
  type WorkflowRow,
} from '../test/factories.ts';
import {
  createRunImportRoute,
  discardImport,
  importBatchSize,
  type ImportResultJson,
  type PreviewCounts,
} from './imports.ts';

const t = useApi();

const FORBIDDEN = { error: 'Você não tem permissão para executar esta ação.' };
const NOT_FOUND = { error: 'Não encontrado' };
const ARCHIVED = { error: 'Este workflow está arquivado' };
const INTERNAL = { error: 'Erro interno. Tente novamente.' };
const LIMIT = { error: IMPORT_LIMIT_MESSAGE, field: 'rows' };

type PreviewBody = { rows: ClassifiedRow[]; counts: PreviewCounts };
type Seeded = SeededOrg & { gestorSession: TestSession; acolhedorSession: TestSession };

async function seed(): Promise<Seeded> {
  const s = await seedOrg(t().admin);
  return {
    ...s,
    gestorSession: await createSession(t().admin, s.gestor),
    acolhedorSession: await createSession(t().admin, s.acolhedor),
  };
}

const preview = (session: TestSession, body: unknown) => call<PreviewBody>('POST', '/api/imports/preview', { session, body });

const run = (session: TestSession, body: unknown, maxRowsPerTx?: number) =>
  call<ImportResultJson>('POST', '/api/imports', {
    session,
    body,
    ...(maxRowsPerTx === undefined
      ? {}
      : {
          deps: {
            routes: ROUTES.map((r) =>
              r.method === 'POST' && r.path === '/api/imports'
                ? { ...r, handler: createRunImportRoute({ maxRowsPerTx }) }
                : r,
            ),
          },
        }),
  });

/** Linhas válidas e com telefones diferentes entre si (e dos visitantes de `seedOrg`). */
const validRows = (n: number, prefix = 'Pessoa'): RawRow[] =>
  Array.from({ length: n }, (_, i) => ({ name: `${prefix} ${i + 1}`, phone: `219${String(i).padStart(8, '0')}` }));

// ---------------------------------------------------------------------------
// Db de teste
// ---------------------------------------------------------------------------

/** Repassa tudo a `inner`, contando as linhas alteradas (INSERT, UPDATE, DELETE) de cada transação confirmada. */
function countingDb(inner: Db): { db: Db; committed: number[] } {
  const committed: number[] = [];
  const db: Db = {
    async connect(): Promise<DbConnection> {
      const conn = await inner.connect();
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

/**
 * Repassa tudo a `inner`, mas lança "falha simulada" uma vez, no primeiro comando que `failOn` aceitar
 * (a transação volta com ROLLBACK). `beforeConnect(n)` roda antes da n-ésima conexão, sem nenhuma
 * emprestada: serve para simular outra requisição entre duas transações.
 */
function faultyDb(
  inner: Db,
  options: { failOn?: (text: string) => boolean; beforeConnect?: (n: number) => Promise<void> },
): Db {
  let failed = false;
  let connects = 0;
  return {
    async connect(): Promise<DbConnection> {
      connects += 1;
      await options.beforeConnect?.(connects);
      const conn = await inner.connect();
      return {
        async query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
          if (!failed && options.failOn?.(text) === true) {
            failed = true;
            throw new Error('falha simulada');
          }
          return conn.query<R>(text, params);
        },
        release: (destroy?: boolean) => conn.release(destroy),
      };
    },
  };
}

async function withDb<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  setDb(db);
  try {
    return await fn();
  } finally {
    setDb(t().db);
  }
}

/** Falha na n-ésima vez que o comando começa com `prefix`. */
function nth(prefix: string, n: number): (text: string) => boolean {
  let seen = 0;
  return (text) => text.trimStart().startsWith(prefix) && ++seen === n;
}

// ---------------------------------------------------------------------------
// Conferências
// ---------------------------------------------------------------------------

type ImportRow = {
  id: string;
  status: string;
  total_rows: number;
  created_count: number;
  skipped: unknown;
  finished_at: Date | null;
  created_by: string;
  stage_id: string;
};

async function importsOf(orgId: string): Promise<ImportRow[]> {
  const { rows } = await t().admin.query<ImportRow>(
    `SELECT id, status, total_rows, created_count, skipped, finished_at, created_by, stage_id
       FROM imports WHERE organization_id = $1 ORDER BY created_at, id`,
    [orgId],
  );
  return rows;
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await t().admin.query<{ n: number }>(`SELECT (${sql})::int AS n`, params);
  return rows[0]?.n ?? 0;
}

/** Linhas da importação e filhos sem visitante (que nunca devem sobrar). */
async function leftovers(importId: string) {
  return {
    visitors: await count('SELECT count(*) FROM visitors WHERE import_id = $1', [importId]),
    orphanEvents: await count(
      'SELECT count(*) FROM visitor_events e WHERE NOT EXISTS (SELECT 1 FROM visitors v WHERE v.id = e.visitor_id)',
    ),
    orphanTags: await count(
      'SELECT count(*) FROM visitor_tags vt WHERE NOT EXISTS (SELECT 1 FROM visitors v WHERE v.id = vt.visitor_id)',
    ),
  };
}

const visibleIn = (workflowId: string) =>
  count('SELECT count(*) FROM visitors WHERE workflow_id = $1 AND visible = true', [workflowId]);

/** Importação `running` gravada direto, com `n` visitantes escondidos (cada um com evento e a tag). */
async function hiddenImport(
  s: { org: { id: string }; gestor: { id: string }; tag: { id: string } },
  workflow: WorkflowRow,
  input: { createdAt: Date; visitors: number },
): Promise<string> {
  const { rows } = await t().admin.query<{ id: string }>(
    `INSERT INTO imports (organization_id, workflow_id, stage_id, created_by, status, total_rows, created_at)
     VALUES ($1, $2, $3, $4, 'running', $5, $6) RETURNING id`,
    [s.org.id, workflow.id, workflow.stages[0]?.id, s.gestor.id, input.visitors, input.createdAt],
  );
  const importId = rows[0]?.id ?? '';
  for (let i = 0; i < input.visitors; i++) {
    const v = await createVisitor(t().admin, {
      workflow,
      visible: false,
      importId,
      tags: [s.tag],
      phone: `3190000${String(i).padStart(4, '0')}`,
    });
    await t().admin.query(
      `INSERT INTO visitor_events (organization_id, visitor_id, type, origin) VALUES ($1, $2, 'created', 'importacao')`,
      [s.org.id, v.id],
    );
  }
  return importId;
}

// ---------------------------------------------------------------------------
// Prévia
// ---------------------------------------------------------------------------

describe('POST /api/imports/preview', () => {
  it('classifica válidas, inválidas e duplicadas (no workflow publicado e no próprio arquivo) sem gravar nada', async () => {
    const s = await seed(); // s.visitor tem o telefone 11987654321 no workflow
    await createVisitor(t().admin, { workflow: s.workflow, visible: false, phone: '11911112222' });
    const other = await createWorkflow(t().admin, { org: s.org });
    await createVisitor(t().admin, { workflow: other, phone: '11933334444' });
    const before = { visitors: await count('SELECT count(*) FROM visitors'), imports: await count('SELECT count(*) FROM imports') };

    const res = await preview(s.gestorSession, {
      workflow_id: s.workflow.id,
      rows: [
        { name: ' Ana  Lima ', phone: '(11) 95555-0001', address: ' Rua A, 10 ' },
        { name: '  ', phone: '11955550002' },
        { name: 'Bia', phone: '123' },
        { name: 'Caio', phone: '11 98765-4321' },
        { name: 'Ana de novo', phone: '11955550001' },
        { name: 'Davi', phone: '11911112222' },
        { name: 'Eva', phone: '11933334444', address: null },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.json.rows).toEqual([
      { index: 0, name: 'Ana Lima', phone: '11955550001', address: 'Rua A, 10', status: 'valid', reason: null },
      { index: 1, name: '', phone: '11955550002', address: null, status: 'invalid', reason: IMPORT_REASONS.emptyName },
      { index: 2, name: 'Bia', phone: '123', address: null, status: 'invalid', reason: IMPORT_REASONS.invalidPhone },
      { index: 3, name: 'Caio', phone: '11987654321', address: null, status: 'duplicate', reason: IMPORT_REASONS.existingPhone },
      { index: 4, name: 'Ana de novo', phone: '11955550001', address: null, status: 'duplicate', reason: IMPORT_REASONS.repeatedPhone },
      // Visitante escondido (importação não publicada) e de outro workflow não contam
      { index: 5, name: 'Davi', phone: '11911112222', address: null, status: 'valid', reason: null },
      { index: 6, name: 'Eva', phone: '11933334444', address: null, status: 'valid', reason: null },
    ]);
    expect(res.json.counts).toEqual({ total: 7, valid: 3, invalid: 2, duplicate: 2 });
    expect({ visitors: await count('SELECT count(*) FROM visitors'), imports: await count('SELECT count(*) FROM imports') }).toEqual(before);
  });

  it('Acolhedor: 403; workflow de outra organização: 404; arquivado ou sem etapas: 422; limites: 422', async () => {
    const s = await seed();
    const outra = await seedOrg(t().admin);
    const archived = await createWorkflow(t().admin, { org: s.org, archived: true });
    const empty = await createWorkflow(t().admin, { org: s.org, stages: [] });
    const body = (workflowId: string, rows: RawRow[] = validRows(1)) => ({ workflow_id: workflowId, rows });

    const acolhedor = await preview(s.acolhedorSession, body(s.workflow.id));
    expect(acolhedor.status).toBe(403);
    expect(acolhedor.json).toEqual(FORBIDDEN);
    expect((await preview(s.gestorSession, body(outra.workflow.id))).json).toEqual(NOT_FOUND);
    expect((await preview(s.gestorSession, body(randomUUID()))).status).toBe(404);
    const arch = await preview(s.gestorSession, body(archived.id));
    expect([arch.status, arch.json]).toEqual([422, ARCHIVED]);
    const noStages = await preview(s.gestorSession, body(empty.id));
    expect([noStages.status, noStages.json]).toEqual([422, { error: 'Este workflow ainda não tem etapas' }]);

    expect((await preview(s.gestorSession, body(s.workflow.id, validRows(2000)))).status).toBe(200);
    const tooMany = await preview(s.gestorSession, body(s.workflow.id, validRows(2001)));
    expect([tooMany.status, tooMany.json]).toEqual([422, LIMIT]);
    const tooBig = await preview(s.gestorSession, body(s.workflow.id, [{ name: 'a'.repeat(5 * 1024 * 1024), phone: '1' }]));
    expect([tooBig.status, tooBig.json]).toEqual([422, LIMIT]);
  });
});

// ---------------------------------------------------------------------------
// Confirmação
// ---------------------------------------------------------------------------

type ImportedVisitorRow = {
  id: string;
  full_name: string;
  phone: string;
  address: string | null;
  workflow_id: string;
  stage_id: string;
  responsible_id: string | null;
  created_by: string;
  visible: boolean;
  first_visit_date: string;
};

async function visitorsOf(importId: string): Promise<ImportedVisitorRow[]> {
  const { rows } = await t().admin.query<ImportedVisitorRow>(
    `SELECT id, full_name, phone, address, workflow_id, stage_id, responsible_id, created_by, visible,
            to_char(first_visit_date, 'YYYY-MM-DD') AS first_visit_date
       FROM visitors WHERE import_id = $1 ORDER BY full_name`,
    [importId],
  );
  return rows;
}

const MIXED: RawRow[] = [
  { name: 'Ana', phone: '(21) 90000-0001', address: 'Rua A' },
  { name: '', phone: '21900000002' },
  { name: 'Bia', phone: '11 98765-4321' }, // já é do visitante de seedOrg
  { name: 'Caio', phone: '21900000001' }, // repete a linha da Ana
  { name: 'Davi', phone: '21900000004' },
];

describe('POST /api/imports', () => {
  it('cria só as válidas, com etapa, Responsável e tags escolhidos, evento de origem importacao, e publica tudo', async () => {
    const s = await seed();
    const tag2 = await createTag(t().admin, { org: s.org });
    const stage = s.workflow.stages[1];
    if (stage === undefined) throw new Error('modelo sem a segunda etapa');

    const res = await run(s.gestorSession, {
      workflow_id: s.workflow.id,
      stage_id: stage.id,
      responsible_id: s.acolhedor.id,
      tag_ids: [s.tag.id, tag2.id],
      include_duplicates: false,
      rows: MIXED,
    });
    expect(res.status).toBe(201);
    expect(res.json).toEqual({
      import_id: expect.any(String),
      total: 5,
      created: 2,
      skipped: { invalid: 1, duplicate: 2 },
    });
    const importId = res.json.import_id;

    const visitors = await visitorsOf(importId);
    expect(visitors.map((v) => [v.full_name, v.phone, v.address])).toEqual([
      ['Ana', '21900000001', 'Rua A'],
      ['Davi', '21900000004', null],
    ]);
    for (const v of visitors) {
      expect(v).toMatchObject({
        workflow_id: s.workflow.id,
        stage_id: stage.id,
        responsible_id: s.acolhedor.id,
        created_by: s.gestor.id,
        visible: true,
      });
      expect(v.first_visit_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    const ids = visitors.map((v) => v.id);

    const { rows: events } = await t().admin.query(
      `SELECT type, origin, to_stage_id, to_stage_name, to_position, to_kind, actor_id, actor_name
         FROM visitor_events WHERE visitor_id = ANY($1::uuid[])`,
      [ids],
    );
    expect(events).toEqual(
      ids.map(() => ({
        type: 'created',
        origin: 'importacao',
        to_stage_id: stage.id,
        to_stage_name: stage.name,
        to_position: stage.position,
        to_kind: stage.kind,
        actor_id: s.gestor.id,
        actor_name: s.gestor.name,
      })),
    );
    const { rows: links } = await t().admin.query<{ visitor_id: string; tag_id: string }>(
      'SELECT visitor_id, tag_id FROM visitor_tags WHERE visitor_id = ANY($1::uuid[]) ORDER BY visitor_id, tag_id',
      [ids],
    );
    expect(links).toHaveLength(4);
    expect(new Set(links.map((l) => l.tag_id))).toEqual(new Set([s.tag.id, tag2.id]));

    expect(await importsOf(s.org.id)).toEqual([
      {
        id: importId,
        status: 'committed',
        total_rows: 5,
        created_count: 2,
        skipped: { invalid: 1, duplicate: 2 },
        finished_at: expect.any(Date),
        created_by: s.gestor.id,
        stage_id: stage.id,
      },
    ]);
    // Aparecem no quadro como os outros
    const board = await call<{ cards?: unknown }>('GET', `/api/workflows/${s.workflow.id}/board`, { session: s.gestorSession });
    expect(board.body).toContain('Davi');
  });

  it('include_duplicates cria também os duplicados, nunca as inválidas; sem stage_id e sem Responsável', async () => {
    const s = await seed();
    const res = await run(s.gestorSession, { workflow_id: s.workflow.id, include_duplicates: true, rows: MIXED });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ total: 5, created: 4, skipped: { invalid: 1, duplicate: 0 } });
    const visitors = await visitorsOf(res.json.import_id);
    expect(visitors.map((v) => v.full_name)).toEqual(['Ana', 'Bia', 'Caio', 'Davi']);
    expect(visitors.every((v) => v.stage_id === s.workflow.stages[0]?.id && v.responsible_id === null)).toBe(true);
    expect(await count('SELECT count(*) FROM visitor_tags vt JOIN visitors v ON v.id = vt.visitor_id WHERE v.import_id = $1', [res.json.import_id])).toBe(0);
  });

  it('reclassifica no servidor: um telefone publicado depois da prévia vira duplicado', async () => {
    const s = await seed();
    const rows = validRows(2);
    expect((await preview(s.gestorSession, { workflow_id: s.workflow.id, rows })).json.counts.valid).toBe(2);
    await createVisitor(t().admin, { workflow: s.workflow, phone: rows[0]?.phone ?? '' });
    const res = await run(s.gestorSession, { workflow_id: s.workflow.id, rows });
    expect(res.json).toMatchObject({ created: 1, skipped: { invalid: 0, duplicate: 1 } });
  });

  it('aceita até 5 tags e recusa 6 com 422 no campo tag_ids, sem gravar nada', async () => {
    const s = await seed();
    const extra = await Promise.all(Array.from({ length: 5 }, () => createTag(t().admin, { org: s.org })));
    const tags = [s.tag, ...extra].map((tag) => tag.id);

    const five = await run(s.gestorSession, { workflow_id: s.workflow.id, tag_ids: tags.slice(0, 5), rows: validRows(2) });
    expect(five.status).toBe(201);
    expect(five.json).toMatchObject({ total: 2, created: 2 });
    const ids = (await visitorsOf(five.json.import_id)).map((v) => v.id);
    expect(await count('SELECT count(*) FROM visitor_tags WHERE visitor_id = ANY($1::uuid[])', [ids])).toBe(10);

    const six = await run(s.gestorSession, { workflow_id: s.workflow.id, tag_ids: tags, rows: validRows(2, 'Outra') });
    expect([six.status, six.json]).toEqual([422, { error: IMPORT_TAGS_LIMIT_MESSAGE, field: 'tag_ids' }]);
    expect(IMPORT_TAGS_LIMIT_MESSAGE).toBe('Escolha no máximo 5 tags por importação');
    expect(await importsOf(s.org.id)).toHaveLength(1);
  });

  it('importBatchSize: floor(maxRowsPerTx / (2 + nTags))', () => {
    expect([0, 1, 3, 5].map((n) => importBatchSize(n))).toEqual([1450, 966, 580, 414]);
    expect(importBatchSize(50)).toBe(55); // o limite do visitante, que a importação não aceita
    expect(importBatchSize(0, 10)).toBe(5);
    expect(importBatchSize(3, 10)).toBe(2);
    expect(() => importBatchSize(9, 10)).toThrow(RangeError);
    expect(() => createRunImportRoute({ maxRowsPerTx: 1 })).toThrow(RangeError);
    expect(() => createRunImportRoute({ maxRowsPerTx: 2_901 })).toThrow(RangeError);
  });

  it.each([
    // limpeza das paradas (0), registro running (1), lotes e publicação (7 visitantes + imports)
    { nTags: 0, committed: [0, 1, 10, 4, 8] },
    { nTags: 3, committed: [0, 1, 10, 10, 10, 5, 8] },
  ])('com maxRowsPerTx = 10 e $nTags tags, cada lote grava no máximo 10 linhas', async ({ nTags, committed }) => {
    const s = await seed();
    const tags = [s.tag, ...(await Promise.all(Array.from({ length: Math.max(0, nTags - 1) }, () => createTag(t().admin, { org: s.org }))))];
    const tagIds = nTags === 0 ? [] : tags.slice(0, nTags).map((tag) => tag.id);
    const counting = countingDb(t().db);
    const res = await withDb(counting.db, () =>
      run(s.gestorSession, { workflow_id: s.workflow.id, tag_ids: tagIds, rows: validRows(7) }, 10),
    );
    expect(res.status).toBe(201);
    expect(res.json.created).toBe(7);
    expect(counting.committed).toEqual(committed);
    const ids = (await visitorsOf(res.json.import_id)).map((v) => v.id);
    expect(ids).toHaveLength(7);
    expect(await count('SELECT count(*) FROM visitor_events WHERE visitor_id = ANY($1::uuid[])', [ids])).toBe(7);
    expect(await count('SELECT count(*) FROM visitor_tags WHERE visitor_id = ANY($1::uuid[])', [ids])).toBe(7 * nTags);
  });

  it.each([
    { where: 'no 2º lote', failOn: () => nth('INSERT INTO visitor_events', 2) },
    { where: 'na publicação', failOn: () => nth('UPDATE visitors SET visible = true', 1) },
  ])('falha $where: nada fica visível nem sobra, e a importação fica failed', async ({ failOn }) => {
    const s = await seed();
    const res = await withDb(faultyDb(t().db, { failOn: failOn() }), () =>
      run(s.gestorSession, { workflow_id: s.workflow.id, tag_ids: [s.tag.id], rows: validRows(7) }, 10),
    );
    expect(res.status).toBe(500);
    expect(res.json).toEqual(INTERNAL);
    const [imported] = await importsOf(s.org.id);
    expect(imported).toMatchObject({ status: 'failed', created_count: 0, finished_at: expect.any(Date) });
    expect(await leftovers(imported?.id ?? '')).toEqual({ visitors: 0, orphanEvents: 0, orphanTags: 0 });
    expect(await visibleIn(s.workflow.id)).toBe(1); // só o visitante de seedOrg
    expect(res.logs.some((l) => l.level === 'warn' && l['importId'] === imported?.id)).toBe(true);
  });

  it('workflow arquivado entre dois lotes: 422, nada fica visível e a importação fica failed', async () => {
    const s = await seed();
    // Conexões: 1 limpeza das paradas, 2 registro running, 3 primeiro lote, 4 segundo lote
    const archiveBeforeSecondBatch = async (n: number) => {
      if (n === 4) {
        await t().admin.query(
          `UPDATE workflows SET archived_at = now(), unique_slot = id::text WHERE id = $1`,
          [s.workflow.id],
        );
      }
    };
    const res = await withDb(faultyDb(t().db, { beforeConnect: archiveBeforeSecondBatch }), () =>
      run(s.gestorSession, { workflow_id: s.workflow.id, rows: validRows(7) }, 10),
    );
    expect([res.status, res.json]).toEqual([422, ARCHIVED]);
    const [imported] = await importsOf(s.org.id);
    expect(imported?.status).toBe('failed');
    expect(await leftovers(imported?.id ?? '')).toEqual({ visitors: 0, orphanEvents: 0, orphanTags: 0 });
  });

  it('limpa as importações paradas há mais de 15 min da organização, e só elas', async () => {
    const s = await seed();
    const outra = await seedOrg(t().admin);
    const now = Date.now();
    const stale = await hiddenImport(s, s.workflow, { createdAt: new Date(now - 16 * 60_000), visitors: 3 });
    const fresh = await hiddenImport(s, s.workflow, { createdAt: new Date(now - 60_000), visitors: 2 });
    const otherOrg = await hiddenImport(outra, outra.workflow, { createdAt: new Date(now - 60 * 60_000), visitors: 1 });

    const res = await run(s.gestorSession, { workflow_id: s.workflow.id, rows: validRows(1) }, 10);
    expect(res.status).toBe(201);

    const status = async (id: string) => (await t().admin.query<{ status: string }>('SELECT status FROM imports WHERE id = $1', [id])).rows[0]?.status;
    expect(await status(stale)).toBe('failed');
    expect(await leftovers(stale)).toEqual({ visitors: 0, orphanEvents: 0, orphanTags: 0 });
    expect(await status(fresh)).toBe('running');
    expect((await leftovers(fresh)).visitors).toBe(2);
    expect(await status(otherOrg)).toBe('running');
    expect((await leftovers(otherOrg)).visitors).toBe(1);
  });

  it('discardImport pode parar e continuar depois; nunca mexe em visitante publicado', async () => {
    const s = await seed();
    const importId = await hiddenImport(s, s.workflow, { createdAt: new Date(), visitors: 3 });
    // Um visitante publicado com o mesmo import_id (já publicado) fica como está
    const published = await createVisitor(t().admin, { workflow: s.workflow, importId, phone: '21999990000' });
    const target = { orgId: s.org.id, importId };
    let calls = 0;
    expect(await discardImport(t().db, target, { maxRowsPerTx: 2, shouldStop: () => ++calls > 2 })).toBe('paused');
    expect((await importsOf(s.org.id))[0]?.status).toBe('running');
    expect(await discardImport(t().db, target, { maxRowsPerTx: 2 })).toBe('failed');
    expect((await importsOf(s.org.id))[0]?.status).toBe('failed');
    expect(await count('SELECT count(*) FROM visitors WHERE import_id = $1 AND visible = false', [importId])).toBe(0);
    expect(await count('SELECT count(*) FROM visitors WHERE id = $1', [published.id])).toBe(1);
    expect(await count('SELECT count(*) FROM visitor_tags WHERE visitor_id = $1', [published.id])).toBe(0);
  });

  it('aceita 2.000 linhas e recusa 2.001', async () => {
    const s = await seed();
    const ok = await run(s.gestorSession, { workflow_id: s.workflow.id, tag_ids: [s.tag.id], rows: validRows(2000) });
    expect(ok.status).toBe(201);
    expect(ok.json).toMatchObject({ total: 2000, created: 2000, skipped: { invalid: 0, duplicate: 0 } });
    expect(await visibleIn(s.workflow.id)).toBe(2001);
    const tooMany = await run(s.gestorSession, { workflow_id: s.workflow.id, rows: validRows(2001, 'Outra') });
    expect([tooMany.status, tooMany.json]).toEqual([422, LIMIT]);
    expect(await importsOf(s.org.id)).toHaveLength(1);
  });

  it('Acolhedor: 403; outra organização: 404; arquivado: 422; etapa, Responsável e tag que não valem: 422; nada é gravado', async () => {
    const s = await seed();
    const outra = await seedOrg(t().admin);
    const archived = await createWorkflow(t().admin, { org: s.org, archived: true });
    const inactive = await createUser(t().admin, { org: s.org, role: 'acolhedor', status: 'deactivated' });
    const otherOrg = await createOrg(t().admin);
    const foreignTag = await createTag(t().admin, { org: otherOrg });
    const base = { workflow_id: s.workflow.id, rows: validRows(2) };

    const acolhedor = await run(s.acolhedorSession, base);
    expect([acolhedor.status, acolhedor.json]).toEqual([403, FORBIDDEN]);
    expect((await run(s.gestorSession, { ...base, workflow_id: outra.workflow.id })).json).toEqual(NOT_FOUND);
    const arch = await run(s.gestorSession, { ...base, workflow_id: archived.id });
    expect([arch.status, arch.json]).toEqual([422, ARCHIVED]);
    const stage = await run(s.gestorSession, { ...base, stage_id: outra.workflow.stages[0]?.id });
    expect([stage.status, stage.json]).toEqual([422, { error: 'Etapa inválida', field: 'stage_id' }]);
    for (const responsible_id of [inactive.id, outra.gestor.id]) {
      const res = await run(s.gestorSession, { ...base, responsible_id });
      expect([res.status, res.json]).toEqual([
        422,
        { error: 'Escolha como Responsável um usuário ativo da organização.', field: 'responsible_id' },
      ]);
    }
    const tag = await run(s.gestorSession, { ...base, tag_ids: [s.tag.id, foreignTag.id] });
    expect([tag.status, tag.json]).toEqual([422, { error: 'Uma das tags escolhidas não existe mais.', field: 'tag_ids' }]);

    expect(await importsOf(s.org.id)).toEqual([]);
    expect(await count('SELECT count(*) FROM visitors WHERE organization_id = $1', [s.org.id])).toBe(1);
  });
});
