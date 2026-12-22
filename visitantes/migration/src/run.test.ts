// run.ts e reconcile.ts (tarefa 21.4; Req. 14.1, 14.6 e 14.7): funções puras (lotes, INSERT,
// reconciliação) e o CLI inteiro contra o PGlite com as migrations reais da API (api/src/test/db.ts),
// pela conexão de superusuário, como o papel `admin` do DSQL. Nada chama a AWS: o teste do script
// roda sem DSQL_ENDPOINT.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { emailKey } from '@visitantes/shared/email';
import { nameKey } from '@visitantes/shared/names';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db, DbConnection, QueryResult, Row } from '../../api/src/db/client.ts';
import { withTx } from '../../api/src/db/retry.ts';
import { useTestDb } from '../../api/src/test/db.ts';
import { destinationId, MAPPED_TABLES, mapV1, type MappedData, type MappedTable } from './map-v1.ts';
import { reconcileWithExisting, type ExistingState } from './reconcile.ts';
import {
  EXIT_FAILED,
  EXIT_MISSING,
  EXIT_OK,
  EXIT_PARTIAL,
  insertStatement,
  planBatches,
  readOnlyDb,
  ReadOnlyViolation,
  rowBytes,
  runCli,
  singleConnectionDb,
  USAGE,
  type BatchLimits,
} from './run.ts';
import { parseV1Export, type V1Event, type V1Export } from './v1-export.ts';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const FIXTURE_PATH = new URL('./fixtures/export-v1.sample.json', import.meta.url);
const SAMPLE = parseV1Export(JSON.parse(await readFile(FIXTURE_PATH, 'utf8')));

// Ids da fixture
const ORG = '6f0c8e2a-1b2c-4d3e-8f40-000000000001';
const CARLA = 'a1a1a1a1-0000-4000-8000-000000000001'; // coordenadora, carla@example.org
const WF = 'b2b2b2b2-0000-4000-8000-000000000001'; // criado pela Carla
const WF_ARCHIVED = 'b2b2b2b2-0000-4000-8000-000000000002';

const X = '0e000000-0000-4000-8000-000000000001'; // organizações de destino nos testes puros
const Y = '0e000000-0000-4000-8000-000000000002';
const Z = '0e000000-0000-4000-8000-000000000003';
const G = '0f000000-0000-4000-8000-000000000001'; // Gestor existente

// ---------------------------------------------------------------------------
// Exports montados à mão
// ---------------------------------------------------------------------------

const uid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 2, 12) + seconds * 1000).toISOString().replace('Z', '000Z');

type Lists = Pick<V1Export, 'organizations' | 'users' | 'workflows' | 'stages' | 'visitors' | 'events'>;

function buildExport(lists: Lists): V1Export {
  const roles = (role: string) => lists.users.filter((u) => u.role === role).length;
  const types = (type: V1Event['type']) => lists.events.filter((e) => e.type === type).length;
  return parseV1Export({
    schemaVersion: 1,
    exportedAt: '2026-12-22T13:00:00.000000Z',
    source: SAMPLE.source,
    counts: {
      organizations: lists.organizations.length,
      users: lists.users.length,
      workflows: lists.workflows.length,
      stages: lists.stages.length,
      visitors: lists.visitors.length,
      events: lists.events.length,
      usersByRole: { coordinator: roles('coordinator'), leader: roles('leader'), secretary: roles('secretary') },
      eventsByType: { created: types('created'), moved: types('moved'), note: types('note'), edited: types('edited') },
    },
    ...lists,
  });
}

/**
 * `orgs` organizações, cada uma com coordenador, líder, um workflow de 3 etapas e `visitors`
 * visitantes; cada visitante com evento de criação, movimentação e nota (`noteLength` caracteres).
 */
function sizedExport({ orgs = 2, visitors = 10, noteLength = 0 }: { orgs?: number; visitors?: number; noteLength?: number }): V1Export {
  const lists: Lists = { organizations: [], users: [], workflows: [], stages: [], visitors: [], events: [] };
  for (let k = 1; k <= orgs; k++) {
    const org = uid('e0000000', k);
    const coord = uid('e1000000', k * 10 + 1);
    const leader = uid('e1000000', k * 10 + 2);
    const wf = uid('e2000000', k);
    const stage = (i: number) => uid('e3000000', k * 10 + i);
    lists.organizations.push({ id: org, name: `Igreja ${k}`, createdAt: at(0) });
    lists.users.push(
      { id: coord, organizationId: org, name: `Coordenação ${k}`, email: `coord${k}@igreja.test`, role: 'coordinator' },
      { id: leader, organizationId: org, name: `Liderança ${k}`, email: `lider${k}@igreja.test`, role: 'leader' },
    );
    lists.workflows.push({ id: wf, organizationId: org, name: 'Visitantes', archivedAt: null, createdBy: coord, createdAt: at(1) });
    ['Primeira visita', 'Contato feito', 'Integrado'].forEach((name, i) => {
      lists.stages.push({
        id: stage(i),
        workflowId: wf,
        name,
        position: i,
        color: 'blue',
        expectedDays: 7,
        kind: i === 2 ? 'done' : 'open',
        createdAt: at(1),
      });
    });
    for (let i = 0; i < visitors; i++) {
      const v = uid('e4000000', k * 1000 + i);
      const base = 100 + i * 10;
      lists.visitors.push({
        id: v,
        organizationId: org,
        workflowId: wf,
        stageId: stage(1),
        groupId: null,
        fullName: `Visitante ${k}-${i}`,
        phone: `119${String(k).padStart(2, '0')}${String(i).padStart(6, '0')}`,
        firstVisitDate: '2026-01-02',
        invitedBy: null,
        notes: null,
        stageEnteredAt: at(base + 5),
        createdBy: leader,
        createdAt: at(base),
        updatedAt: at(base + 5),
      });
      const event = (j: number, type: V1Event['type'], extra: Partial<V1Event>): V1Event => ({
        id: uid('e5000000', k * 100_000 + i * 10 + j),
        visitorId: v,
        type,
        fromStageId: null,
        toStageId: null,
        fromStageName: null,
        toStageName: null,
        note: null,
        createdBy: leader,
        createdAt: at(base + j),
        ...extra,
      });
      lists.events.push(
        event(0, 'created', { toStageId: stage(0), toStageName: 'Primeira visita' }),
        event(5, 'moved', {
          fromStageId: stage(0),
          toStageId: stage(1),
          fromStageName: 'Primeira visita',
          toStageName: 'Contato feito',
          createdBy: coord,
        }),
        event(7, 'note', { note: noteLength > 0 ? 'n'.repeat(noteLength) : `Anotação ${k}-${i}` }),
      );
    }
  }
  return buildExport(lists);
}

const emptyExisting = (): ExistingState => ({
  organizations: [],
  users: [],
  activeWorkflows: [],
  present: { workflows: new Set(), stages: new Set(), visitors: new Set(), notes: new Set(), visitor_events: new Set() },
});

const mapped = (data: V1Export): MappedData => mapV1(data, { now: new Date(NOW) });

function rowCounts(data: MappedData): Record<MappedTable, number> {
  return Object.fromEntries(MAPPED_TABLES.map((t) => [t, data[t].length])) as Record<MappedTable, number>;
}

/** Todos os valores de referência a usuário nas linhas (para conferir que nenhum aponta para o id trocado). */
function userRefs(rows: Pick<MappedData, 'workflows' | 'visitors' | 'notes' | 'visitor_events'>): (string | null)[] {
  return [
    ...rows.workflows.map((w) => w.created_by),
    ...rows.visitors.flatMap((v) => [v.responsible_id, v.created_by]),
    ...rows.notes.map((n) => n.author_id),
    ...rows.visitor_events.map((e) => e.actor_id),
  ];
}

// ---------------------------------------------------------------------------
// Funções puras
// ---------------------------------------------------------------------------

describe('planBatches, rowBytes e insertStatement', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ legacy_id: `id-${i}`, body: 'x'.repeat(10) }));

  it('corta por linhas e por bytes sem mudar a ordem; linha maior que o limite fica sozinha', () => {
    const size = rowBytes(rows[0]!); // 4 + 10
    expect(planBatches(rows, { maxRows: 3, maxBytes: 1e9 }).map((b) => b.length)).toEqual([3, 3, 1]);
    expect(planBatches(rows, { maxRows: 100, maxBytes: size * 2 }).map((b) => b.length)).toEqual([2, 2, 2, 1]);
    expect(planBatches(rows, { maxRows: 100, maxBytes: size * 2 - 1 }).map((b) => b.length)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(planBatches(rows, { maxRows: 2, maxBytes: size * 3 }).flat()).toEqual(rows);
    expect(planBatches([], { maxRows: 2, maxBytes: 10 })).toEqual([]);
    expect(() => planBatches(rows, { maxRows: 0, maxBytes: 10 })).toThrow();
  });

  it('rowBytes conta texto em UTF-8, 8 por número, 1 por booleano e nada por NULL', () => {
    expect(rowBytes({ a: 'ação', b: 3, c: true, d: null })).toBe(6 + 8 + 1);
    expect(rowBytes({ a: '😀' })).toBe(4);
  });

  it('insertStatement monta um INSERT de várias linhas com ON CONFLICT (legacy_id) DO NOTHING', () => {
    const statement = insertStatement('notes', [
      { id: 'a', body: 'x', legacy_id: 'l1' },
      { id: 'b', body: 'y', legacy_id: 'l2' },
    ]);
    expect(statement.text).toBe(
      'INSERT INTO notes (id, body, legacy_id) VALUES ($1, $2, $3), ($4, $5, $6) ON CONFLICT (legacy_id) DO NOTHING',
    );
    expect(statement.params).toEqual(['a', 'x', 'l1', 'b', 'y', 'l2']);
    expect(() => insertStatement('notes', [{ id: 'a', legacy_id: 'l' }, { id: 'b', body: 'y', legacy_id: 'l' }])).toThrow(
      /colunas diferentes/,
    );
    expect(() => insertStatement('notes', [{ id: 'a' }])).toThrow(/sem legacy_id/);
    expect(() => insertStatement('notes', [])).toThrow(/vazio/);
  });
});

describe('reconcileWithExisting', () => {
  const m = mapped(SAMPLE);
  const carlaId = destinationId('users', CARLA);

  it('sem nada no destino, devolve o mapeamento como está', () => {
    const rec = reconcileWithExisting(m, emptyExisting());
    for (const table of MAPPED_TABLES) {
      expect(rec.rows[table]).toEqual(m[table]);
      expect(rec.expected[table]).toEqual(m[table].map((r) => r.id));
      expect(rec.alreadyPresent[table]).toBe(0);
    }
    expect(rec.links).toEqual({ organizations: [], users: [] });
    expect(rec.organizationIds).toEqual([destinationId('organizations', ORG)]);
    expect(rec.conflicts).toEqual([]);
    expect(rec.warnings).toEqual([]);
  });

  it('--target-org com Gestor do mesmo e-mail: organização adotada, usuário reaproveitado e referências trocadas', () => {
    const existing: ExistingState = {
      ...emptyExisting(),
      organizations: [{ id: X, legacy_id: null }],
      users: [{ id: G, organization_id: X, email_key: 'carla@example.org', legacy_id: null }],
    };
    const rec = reconcileWithExisting(m, existing, { targetOrgs: new Map([[ORG, X]]) });

    expect(rec.conflicts).toEqual([]);
    expect(rec.rows.organizations).toEqual([]);
    expect(rec.links).toEqual({ organizations: [{ id: X, legacy_id: ORG }], users: [{ id: G, legacy_id: CARLA }] });
    expect(rec.organizations).toEqual([{ legacyId: ORG, id: X, how: 'target' }]);
    expect(rec.users.find((u) => u.legacyId === CARLA)).toEqual({ legacyId: CARLA, id: G, how: 'reused' });
    expect(rec.rows.users.map((u) => u.legacy_id)).toEqual(m.users.map((u) => u.legacy_id).filter((id) => id !== CARLA));
    for (const table of MAPPED_TABLES.filter((t) => t !== 'organizations')) {
      expect(rec.rows[table].every((r) => r.organization_id === X)).toBe(true);
    }
    expect(rec.rows.workflows.find((w) => w.legacy_id === WF)?.created_by).toBe(G);
    expect(userRefs(rec.rows)).not.toContain(carlaId);
    expect(userRefs(rec.rows)).toContain(G);
    expect(rec.expected.organizations).toEqual([X]);
    expect(rec.expected.users).toContain(G);
    expect(rec.expected.users).not.toContain(carlaId);
    expect(rec.warnings.map((w) => w.code).sort()).toEqual(['organization_adopted', 'user_reused']);
    // O mapeamento de entrada não muda.
    expect(m.workflows.find((w) => w.legacy_id === WF)?.created_by).toBe(carlaId);
  });

  it('depois de adotada, a organização e o usuário são achados pelo legacy_id, sem --target-org', () => {
    const existing: ExistingState = {
      ...emptyExisting(),
      organizations: [{ id: X, legacy_id: ORG }],
      users: [{ id: G, organization_id: X, email_key: 'carla@example.org', legacy_id: CARLA }],
    };
    const rec = reconcileWithExisting(m, existing);
    expect(rec.conflicts).toEqual([]);
    expect(rec.organizations).toEqual([{ legacyId: ORG, id: X, how: 'migrated' }]);
    expect(rec.users.find((u) => u.legacyId === CARLA)?.how).toBe('migrated');
    expect(rec.links).toEqual({ organizations: [], users: [] });
    expect(rec.alreadyPresent.organizations).toBe(1);
    expect(rec.alreadyPresent.users).toBe(1);
    expect(rec.rows.workflows.find((w) => w.legacy_id === WF)?.created_by).toBe(G);
  });

  it('e-mail cadastrado em outra organização é conflito, e a mensagem não mostra o e-mail', () => {
    const existing: ExistingState = {
      ...emptyExisting(),
      users: [{ id: G, organization_id: Y, email_key: 'carla@example.org', legacy_id: null }],
    };
    const rec = reconcileWithExisting(m, existing);
    expect(rec.conflicts.map((c) => [c.code, c.legacyId])).toEqual([['email_in_other_org', CARLA]]);
    expect(rec.conflicts[0]?.message).toContain(`--target-org ${ORG}=${Y}`);
    expect(rec.conflicts[0]?.message).not.toMatch(/carla/i);
  });

  it.each([
    ['target_org_not_found', [], new Map([[ORG, Z]])],
    ['target_org_linked', [{ id: Z, legacy_id: Y }], new Map([[ORG, Z]])],
    ['organization_migrated_elsewhere', [{ id: X, legacy_id: ORG }, { id: Z, legacy_id: null }], new Map([[ORG, Z]])],
    ['target_org_unknown', [{ id: Z, legacy_id: null }], new Map([[Y, Z]])],
  ] as const)('--target-org recusado: %s', (code, organizations, targets) => {
    const rec = reconcileWithExisting(m, { ...emptyExisting(), organizations: [...organizations] }, { targetOrgs: targets });
    expect(rec.conflicts.map((c) => c.code)).toEqual([code]);
  });

  it('workflow ativo com o mesmo nome na organização de destino ganha sufixo; o já migrado e o arquivado não', () => {
    const name = m.workflows.find((w) => w.legacy_id === WF)!.name;
    const existing: ExistingState = {
      ...emptyExisting(),
      organizations: [{ id: X, legacy_id: null }],
      activeWorkflows: [
        { organization_id: X, name_key: nameKey(name) },
        { organization_id: X, name_key: nameKey(m.workflows.find((w) => w.legacy_id === WF_ARCHIVED)!.name) },
      ],
    };
    const rec = reconcileWithExisting(m, existing, { targetOrgs: new Map([[ORG, X]]) });
    const wf = rec.rows.workflows.find((w) => w.legacy_id === WF)!;
    expect([wf.name, wf.name_key]).toEqual([`${name} (2)`, nameKey(`${name} (2)`)]);
    expect(rec.rows.workflows.find((w) => w.legacy_id === WF_ARCHIVED)).toEqual({
      ...m.workflows.find((w) => w.legacy_id === WF_ARCHIVED),
      organization_id: X,
    });
    expect(rec.warnings.filter((w) => w.code === 'name_renamed').map((w) => w.legacyId)).toEqual([WF]);

    const present = { ...existing, present: { ...existing.present, workflows: new Set([WF]) } };
    const again = reconcileWithExisting(m, present, { targetOrgs: new Map([[ORG, X]]) });
    expect(again.rows.workflows.find((w) => w.legacy_id === WF)?.name).toBe(name);
    expect(again.alreadyPresent.workflows).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// CLI contra o PGlite
// ---------------------------------------------------------------------------

describe('run.ts no PGlite com as migrations reais', () => {
  const t = useTestDb();
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'migrate-v1-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  let files = 0;
  /** Grava o export num arquivo temporário e devolve os argumentos --file e --sha256. */
  async function exportArgs(data: V1Export | URL): Promise<string[]> {
    const body = data instanceof URL ? await readFile(data) : Buffer.from(JSON.stringify(data));
    const path = join(dir, `export-${++files}.json`);
    await writeFile(path, body);
    return ['--file', path, '--sha256', createHash('sha256').update(body).digest('hex')];
  }

  type Result = { code: number; out: string; err: string };
  async function run(args: string[], options: { limits?: Partial<BatchLimits>; wrap?: (db: Db) => Db } = {}): Promise<Result> {
    const out: string[] = [];
    const err: string[] = [];
    const base = singleConnectionDb(t().admin);
    const code = await runCli(
      args,
      {
        connect: async () => ({ db: options.wrap?.(base) ?? base, close: async () => {}, label: 'pglite' }),
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        now: () => NOW,
        ...(options.limits === undefined ? {} : { limits: options.limits }),
      },
      { INIT_CWD: dir },
    );
    return { code, out: out.join('\n'), err: err.join('\n') };
  }

  /** Números da linha da tabela no relatório ou no plano. */
  function tableRow(output: string, table: MappedTable): number[] {
    const line = output.split('\n').find((l) => new RegExp(`^${table}\\s+\\d`).test(l));
    if (line === undefined) throw new Error(`linha de ${table} não encontrada:\n${output}`);
    return line.trim().split(/\s+/).slice(1).map(Number);
  }

  async function countAll(): Promise<Record<MappedTable, number>> {
    const counts = {} as Record<MappedTable, number>;
    for (const table of MAPPED_TABLES) {
      counts[table] = (await t().admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n;
    }
    return counts;
  }

  async function count(sql: string, params: unknown[] = []): Promise<number> {
    return (await t().admin.query<{ n: number }>(sql, params)).rows[0]!.n;
  }

  /** Organização e Gestor criados como o create-org faz (sem legacy_id). */
  async function existingOrgWithGestor(email: string): Promise<{ orgId: string; userId: string }> {
    const org = await t().admin.query<{ id: string }>("INSERT INTO organizations (name) VALUES ('Igreja de destino') RETURNING id::text AS id");
    const orgId = org.rows[0]!.id;
    const user = await t().admin.query<{ id: string }>(
      `INSERT INTO users (organization_id, name, email, email_key, role, status)
       VALUES ($1, 'Gestor do create-org', $2, $3, 'gestor', 'invited') RETURNING id::text AS id`,
      [orgId, email, emailKey(email)],
    );
    return { orgId, userId: user.rows[0]!.id };
  }

  it('grava a fixture e um export com duas organizações; a segunda execução não insere nada', async () => {
    const sources = [FIXTURE_PATH, sizedExport({ orgs: 2, visitors: 10 })] as const;
    const expected = { ...rowCounts(mapped(SAMPLE)) };
    const sized = rowCounts(mapped(sources[1]));
    for (const table of MAPPED_TABLES) expected[table] += sized[table];

    for (const source of sources) {
      const first = await run(await exportArgs(source));
      expect(first.err).toBe('');
      expect(first.code).toBe(EXIT_OK);
      expect(first.out).toContain('Destino confere');
      expect(first.out).toContain('Convites não foram enviados');
    }
    expect(await countAll()).toEqual(expected);

    for (const source of sources) {
      const data = source instanceof URL ? SAMPLE : source;
      const again = await run(await exportArgs(source));
      expect(again.code).toBe(EXIT_OK);
      for (const table of MAPPED_TABLES) {
        const n = mapped(data)[table].length;
        // origem, mapeado, inseridas agora, no destino, faltando
        expect(tableRow(again.out, table).slice(1)).toEqual([n, 0, n, 0]);
      }
    }
    expect(await countAll()).toEqual(expected);
  });

  it('lotes de 7 linhas: várias transações por tabela, na ordem das chaves estrangeiras', async () => {
    const data = sizedExport({ orgs: 2, visitors: 10 }); // 20 visitantes, 20 notas, 40 eventos
    const result = await run(await exportArgs(data), { limits: { maxRows: 7 } });
    expect(result.code).toBe(EXIT_OK);

    const batches = [...result.out.matchAll(/^(\w+): lote (\d+)\/(\d+) \((\d+) linha/gm)].map((m) => ({
      table: m[1] as MappedTable,
      index: Number(m[2]),
      total: Number(m[3]),
      rows: Number(m[4]),
    }));
    const order = batches.map((b) => MAPPED_TABLES.indexOf(b.table));
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    const perTable = (table: MappedTable) => batches.filter((b) => b.table === table);
    expect(perTable('visitors').map((b) => b.rows)).toEqual([7, 7, 6]);
    expect(perTable('notes').map((b) => b.rows)).toEqual([7, 7, 6]);
    expect(perTable('visitor_events')).toHaveLength(6);
    expect(batches.every((b) => b.rows <= 7)).toBe(true);
    expect(await countAll()).toEqual(rowCounts(mapped(data)));
  });

  it('o limite de bytes divide os lotes de notas longas', async () => {
    const data = sizedExport({ orgs: 1, visitors: 9, noteLength: 2000 });
    const maxBytes = 5_000; // cabem duas notas de 2.000 caracteres e os ids
    const noteRows = mapped(data).notes;
    expect(rowBytes(noteRows[0]!) * 2).toBeLessThanOrEqual(maxBytes);
    expect(rowBytes(noteRows[0]!) * 3).toBeGreaterThan(maxBytes);

    const result = await run(await exportArgs(data), { limits: { maxBytes } });
    expect(result.code).toBe(EXIT_OK);
    const notes = [...result.out.matchAll(/^notes: lote \d+\/\d+ \((\d+) linha/gm)].map((m) => Number(m[1]));
    expect(notes).toEqual([2, 2, 2, 2, 1]);
    expect(await count("SELECT count(*)::int AS n FROM notes WHERE char_length(body) = 2000")).toBe(9);
  });

  it('--dry-run não grava nada e mostra o que seria gravado', async () => {
    const data = sizedExport({ orgs: 2, visitors: 3 });
    const m = mapped(data);
    const args = await exportArgs(data);

    const dry = await run([...args, '--dry-run']);
    expect(dry.code).toBe(EXIT_OK);
    expect(dry.out).toContain('Dry-run: nada foi gravado.');
    expect(await countAll()).toEqual(Object.fromEntries(MAPPED_TABLES.map((t) => [t, 0])));
    for (const table of MAPPED_TABLES) {
      // origem, mapeado, já no destino, a gravar
      expect(tableRow(dry.out, table).slice(1)).toEqual([m[table].length, 0, m[table].length]);
    }

    expect((await run(args)).code).toBe(EXIT_OK);
    const after = await run([...args, '--dry-run']);
    expect(after.code).toBe(EXIT_OK);
    for (const table of MAPPED_TABLES) expect(tableRow(after.out, table).slice(1)).toEqual([m[table].length, m[table].length, 0]);
  });

  it('a conexão do dry-run é somente leitura: o comando de escrita nem chega ao banco, e o banco recusa SELECT FOR UPDATE', async () => {
    const db = readOnlyDb(singleConnectionDb(t().admin));
    await expect(withTx(db, (tx) => tx.query("INSERT INTO organizations (name) VALUES ('x')"))).rejects.toBeInstanceOf(ReadOnlyViolation);
    await expect(withTx(db, (tx) => tx.query('SELECT id FROM organizations FOR UPDATE'))).rejects.toMatchObject({ code: '25006' });
    const ro = await withTx(db, (tx) => tx.query<{ ro: string }>("SELECT current_setting('transaction_read_only') AS ro"));
    expect(ro.rows).toEqual([{ ro: 'on' }]);
    expect(await count('SELECT count(*)::int AS n FROM organizations')).toBe(0);
  });

  it('--target-org com Gestor do mesmo e-mail de uma coordenadora da v1: reaproveita o Gestor, sem 23505', async () => {
    const { orgId, userId } = await existingOrgWithGestor('Carla@Example.org');
    const args = await exportArgs(FIXTURE_PATH);
    const m = mapped(SAMPLE);

    const dry = await run([...args, '--dry-run', '--target-org', orgId]);
    expect(dry.code).toBe(EXIT_OK);
    expect(dry.out).toContain(`Organização da v1 ${ORG} → destino ${orgId} (existente, escolhida com --target-org).`);
    expect(dry.out).toContain(`usuário da v1 ${CARLA} → usuário existente ${userId}`);
    expect(await count('SELECT count(*)::int AS n FROM organizations WHERE legacy_id IS NOT NULL')).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM users WHERE legacy_id IS NOT NULL')).toBe(0);

    const result = await run([...args, '--target-org', orgId]);
    expect(result.err).toBe('');
    expect(result.code).toBe(EXIT_OK);
    expect(await countAll()).toEqual({ ...rowCounts(m), organizations: 1 });
    const gestor = await t().admin.query('SELECT name, role, status, legacy_id::text AS legacy_id FROM users WHERE id = $1', [userId]);
    expect(gestor.rows).toEqual([{ name: 'Gestor do create-org', role: 'gestor', status: 'invited', legacy_id: CARLA }]);
    expect((await t().admin.query('SELECT legacy_id::text AS l, name FROM organizations')).rows).toEqual([
      { l: ORG, name: 'Igreja de destino' },
    ]);
    const carla = destinationId('users', CARLA);
    expect(await count('SELECT count(*)::int AS n FROM workflows WHERE created_by = $1', [userId])).toBe(1);
    expect(
      await count(
        `SELECT ((SELECT count(*) FROM users WHERE id = $1) + (SELECT count(*) FROM workflows WHERE created_by = $1)
              + (SELECT count(*) FROM visitors WHERE created_by = $1 OR responsible_id = $1)
              + (SELECT count(*) FROM notes WHERE author_id = $1) + (SELECT count(*) FROM visitor_events WHERE actor_id = $1))::int AS n`,
        [carla],
      ),
    ).toBe(0);
    for (const table of MAPPED_TABLES.filter((tb) => tb !== 'organizations')) {
      expect(await count(`SELECT count(*)::int AS n FROM ${table} WHERE organization_id <> $1`, [orgId])).toBe(0);
    }

    // Sem --target-org: a organização e a Gestora são achadas pelo legacy_id e nada entra de novo.
    const again = await run(args);
    expect(again.code).toBe(EXIT_OK);
    for (const table of MAPPED_TABLES) expect(tableRow(again.out, table)[2]).toBe(0);
    expect(await countAll()).toEqual({ ...rowCounts(m), organizations: 1 });
  });

  it('mesmo e-mail em outra organização: recusa a execução inteira sem gravar nada', async () => {
    const { orgId } = await existingOrgWithGestor('CARLA@example.org');
    const other = (await t().admin.query<{ id: string }>("INSERT INTO organizations (name) VALUES ('Outra') RETURNING id::text AS id")).rows[0]!
      .id;
    const args = await exportArgs(FIXTURE_PATH);

    for (const extra of [[], ['--target-org', other]]) {
      const result = await run([...args, ...extra]);
      expect(result.code).toBe(EXIT_FAILED);
      expect(result.err).toContain('Nada foi gravado.');
      expect(result.err).toContain(`email_in_other_org: `);
      expect(result.err).toContain(`--target-org ${ORG}=${orgId}`);
      expect(`${result.out}\n${result.err}`).not.toMatch(/carla@/i);
      expect(await countAll()).toEqual({ organizations: 2, users: 1, workflows: 0, stages: 0, visitors: 0, notes: 0, visitor_events: 0 });
    }
    // O dry-run mostra o mesmo conflito.
    expect((await run([...args, '--dry-run'])).code).toBe(EXIT_FAILED);
  });

  it('--report-only acusa a linha que falta no destino; gravar de novo completa', async () => {
    const data = sizedExport({ orgs: 1, visitors: 4 });
    const args = await exportArgs(data);
    expect((await run(args)).code).toBe(EXIT_OK);
    expect((await run([...args, '--report-only'])).code).toBe(EXIT_OK);

    await t().admin.query('DELETE FROM visitor_events WHERE id = (SELECT id FROM visitor_events ORDER BY id LIMIT 1)');
    const report = await run([...args, '--report-only']);
    expect(report.code).toBe(EXIT_MISSING);
    expect(report.err).toContain('Faltam linhas no destino: visitor_events (1).');
    const n = mapped(data).visitor_events.length;
    // origem, mapeado, no destino, faltando
    expect(tableRow(report.out, 'visitor_events')).toEqual([n, n, n - 1, 1]);
    expect(tableRow(report.out, 'visitors')).toEqual([4, 4, 4, 0]);

    const fill = await run(args);
    expect(fill.code).toBe(EXIT_OK);
    expect(tableRow(fill.out, 'visitor_events')).toEqual([n, n, 1, n, 0]);
    expect(tableRow(fill.out, 'visitors')).toEqual([4, 4, 0, 4, 0]);
    expect((await run([...args, '--report-only'])).code).toBe(EXIT_OK);
  });

  it('gravação interrompida no meio sai com 2, e a próxima execução completa sem duplicar', async () => {
    const data = sizedExport({ orgs: 2, visitors: 10 });
    const args = await exportArgs(data);
    /** Faz falhar o `nth` INSERT na tabela, depois do BEGIN (o withTx faz ROLLBACK e não repete). */
    const failOn = (table: MappedTable, nth: number) => (db: Db): Db => {
      let seen = 0;
      return {
        async connect(): Promise<DbConnection> {
          const conn = await db.connect();
          return {
            query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
              if (text.startsWith(`INSERT INTO ${table} `) && ++seen === nth) return Promise.reject(new Error('falha injetada no teste'));
              return conn.query<R>(text, params);
            },
            release: (destroy?: boolean) => conn.release(destroy),
          };
        },
      };
    };

    const first = await run(args, { limits: { maxRows: 7 }, wrap: failOn('organizations', 1) });
    expect(first.code).toBe(EXIT_FAILED);
    expect(first.err).toContain('organizations, lote 1/1: falha injetada no teste');
    expect(await countAll()).toEqual(Object.fromEntries(MAPPED_TABLES.map((t) => [t, 0])));

    const partial = await run(args, { limits: { maxRows: 7 }, wrap: failOn('visitors', 2) });
    expect(partial.code).toBe(EXIT_PARTIAL);
    expect(partial.err).toContain('visitors, lote 2/3: falha injetada no teste');
    expect(partial.err).toContain('Rode o mesmo comando de novo');
    expect(await count('SELECT count(*)::int AS n FROM visitors')).toBe(7);
    expect(await count('SELECT count(*)::int AS n FROM notes')).toBe(0);

    const rest = await run(args, { limits: { maxRows: 7 } });
    expect(rest.code).toBe(EXIT_OK);
    expect(tableRow(rest.out, 'visitors')).toEqual([20, 20, 13, 20, 0]);
    expect(tableRow(rest.out, 'workflows')).toEqual([2, 2, 0, 2, 0]);
    expect(await countAll()).toEqual(rowCounts(mapped(data)));
  });

  it('a saída não tem dados pessoais e --warnings-file grava a lista completa com permissão 600', async () => {
    const args = await exportArgs(FIXTURE_PATH);
    const warningsPath = join(dir, 'avisos.json');
    await writeFile(warningsPath, 'antigo', { mode: 0o644 });

    const dry = await run([...args, '--dry-run', '--warnings-file', 'avisos.json']); // relativo ao INIT_CWD
    const write = await run(args);
    expect([dry.code, write.code]).toEqual([EXIT_OK, EXIT_OK]);

    expect((await stat(warningsPath)).mode & 0o777).toBe(0o600);
    const file = JSON.parse(await readFile(warningsPath, 'utf8')) as { exportSha256: string; warnings: { code: string }[] };
    const m = mapped(SAMPLE);
    expect(file.exportSha256).toBe(args[3]);
    expect(file.warnings.map((w) => w.code)).toEqual(m.warnings.map((w) => w.code));
    for (const code of new Set(m.warnings.map((w) => w.code))) {
      expect(dry.out).toContain(`  ${code}: ${m.warnings.filter((w) => w.code === code).length}`);
    }

    const personal = [
      ...SAMPLE.users.flatMap((u) => [u.email, u.name]),
      ...SAMPLE.visitors.flatMap((v) => [v.fullName, v.phone, v.notes, v.invitedBy]),
      ...SAMPLE.visitors.map((v) => (v.phone ?? '').replace(/\D/g, '')),
      ...SAMPLE.events.map((e) => e.note),
    ].filter((s): s is string => s !== null && s.length >= 4);
    const output = [dry.out, dry.err, write.out, write.err].join('\n');
    for (const text of personal) expect(output).not.toContain(text);
  });

  it('argumentos inválidos saem com 1 antes de ler o arquivo ou conectar', async () => {
    const args = await exportArgs(sizedExport({ orgs: 2, visitors: 1 }));
    const sha = args[3]!;
    const cases: [string[], RegExp][] = [
      [['--file', args[1]!], /--sha256/],
      [['--sha256', sha], /--file/],
      [[...args, '--dry-run', '--report-only'], /não os dois/],
      [[...args, '--batch-rows', '0'], /--batch-rows/],
      [[...args, '--batch-rows', '2501'], /--batch-rows/],
      [[...args, '--target-org', 'igreja'], /--target-org/],
      [[...args, '--target-org', X, '--target-org', Y], /--target-org/],
      [[...args, '--target-org', X], /o export tem 2 organizações/],
      [[...args, '--bogus'], /Opção desconhecida/],
      [['--file', args[1]!, '--sha256', 'f'.repeat(64)], /SHA-256 do arquivo/],
      [['--file', join(dir, 'nao-existe.json'), '--sha256', sha], /não encontrado/],
    ];
    for (const [argv, message] of cases) {
      const err: string[] = [];
      const code = await runCli(argv, {
        connect: () => Promise.reject(new Error('não devia conectar')),
        out: () => {},
        err: (line) => err.push(line),
        now: () => NOW,
      });
      expect({ argv, code }).toEqual({ argv, code: EXIT_FAILED });
      expect(err.join('\n')).toMatch(message);
    }
    const out: string[] = [];
    expect(await runCli(['--help'], { connect: () => Promise.reject(new Error('não')), out: (l) => out.push(l), err: () => {}, now: () => NOW })).toBe(
      EXIT_OK,
    );
    expect(out).toEqual([USAGE]);
  });
});

// O Operador roda `npm run migrate:v1`, que empacota o run.ts com o esbuild e executa o resultado. Este
// teste roda o mesmo script (lido do package.json, com o arquivo de saída numa pasta temporária) sem
// DSQL_ENDPOINT, então nada chega à AWS. Se o bundle não executasse o main, sairia com 0.
describe('script migrate:v1', () => {
  const MIGRATION_DIR = join(import.meta.dirname, '..');
  const OUTFILE = 'dist/run.mjs';
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'migrate-v1-script-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function runScript(args: string[]) {
    const pkg = JSON.parse(await readFile(join(MIGRATION_DIR, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    const script = pkg.scripts['migrate:v1'] ?? '';
    expect(script).toContain(`--outfile=${OUTFILE} && node ${OUTFILE}`);
    const command = script.replaceAll(OUTFILE, `'${join(dir, 'run.mjs')}'`);
    const bins = [join(MIGRATION_DIR, 'node_modules', '.bin'), join(MIGRATION_DIR, '..', 'node_modules', '.bin'), dirname(process.execPath)];
    return promisify(execFile)('/bin/sh', ['-c', `${command} "$@"`, 'migrate:v1', ...args], {
      cwd: MIGRATION_DIR,
      env: { ...process.env, PATH: [...bins, process.env['PATH'] ?? ''].join(delimiter), DSQL_ENDPOINT: '', INIT_CWD: MIGRATION_DIR },
      timeout: 60_000,
    });
  }

  it('sem DSQL_ENDPOINT sai com 1 e diz o que falta; SHA-256 errado também sai com 1', async () => {
    const file = 'src/fixtures/export-v1.sample.json';
    const sha = createHash('sha256').update(await readFile(FIXTURE_PATH)).digest('hex');
    await expect(runScript(['--file', file, '--sha256', sha, '--dry-run'])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('DSQL_ENDPOINT'),
    });
    await expect(runScript(['--file', file, '--sha256', 'f'.repeat(64)])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('SHA-256 do arquivo'),
    });
  }, 60_000);
});
