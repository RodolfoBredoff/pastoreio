// Medição de desempenho de `GET /api/reports` (tarefa 14.8) numa organização grande, no PGlite.
// Fica fora da suíte normal; para rodar: REPORTS_PERF=1 npx vitest run src/routes/reports.perf.test.ts
//
// Organização: 1 Gestor, 10 Acolhedores, 2 workflows do modelo inicial, 8 tags, 5.000 visitantes
// (2 tags cada), 20.000 movimentações e 5.000 eventos `created`, 10.000 contatos e 5.000 notas
// comuns, espalhados por 2026. O PGlite roda em WASM numa thread só, então os tempos servem de
// ordem de grandeza, não de previsão do DSQL (que tem a latência de rede de cada consulta).
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { computeReport, type Report } from '@visitantes/shared/reports/compute';
import { periodBounds, resolvePeriod } from '@visitantes/shared/reports/periods';
import { withTx } from '../db/retry.ts';
import { loadReportData } from '../repos/reports.ts';
import { call, useApi, type QueryValue } from '../test/call.ts';
import { createOrg, createSession, createTag, createUser, createWorkflow } from '../test/factories.ts';

const t = useApi();

const NOW = Date.parse('2026-12-22T15:00:00.000Z');
const VISITORS = 5_000;
const MOVEMENTS = 20_000;
const CONTACTS = 10_000;

describe.runIf(process.env['REPORTS_PERF'] === '1')('GET /api/reports: desempenho', () => {
  it('5.000 visitantes e 25.000 eventos: bem abaixo dos 29 s da Lambda', async () => {
    const sql = t().admin;
    const seedStart = performance.now();
    const org = await createOrg(sql);
    const gestor = await createUser(sql, { org, role: 'gestor' });
    const acolhedores = [];
    for (let i = 0; i < 10; i++) acolhedores.push(await createUser(sql, { org, role: 'acolhedor' }));
    const workflows = [await createWorkflow(sql, { org }), await createWorkflow(sql, { org })];
    const stageIds = workflows.flatMap((w) => w.stages.map((s) => s.id));
    const tags = [];
    for (let i = 0; i < 8; i++) tags.push(await createTag(sql, { org }));
    const acolhedorIds = acolhedores.map((a) => a.id);

    await sql.query(
      `INSERT INTO visitors (organization_id, workflow_id, stage_id, responsible_id, full_name, phone, first_visit_date,
         stage_entered_at)
       SELECT $1::uuid, ($2::uuid[])[1 + i % 2], ($3::uuid[])[1 + (i % 2) * 5 + i % 5], ($4::uuid[])[1 + i % 11],
              'Visitante ' || i, '1199' || lpad(i::text, 7, '0'), date '2026-01-01' + (i % 365),
              timestamptz '2026-01-01 12:00:00+00' + (i % 365) * interval '1 day'
         FROM generate_series(1, ${VISITORS}) AS i`,
      [org.id, workflows.map((w) => w.id), stageIds, [...acolhedorIds, null]],
    );
    const numbered = `WITH v AS (SELECT id, stage_id, row_number() OVER (ORDER BY id) AS rn FROM visitors WHERE organization_id = $1)`;
    await sql.query(
      `${numbered}
       INSERT INTO visitor_tags (visitor_id, tag_id, organization_id)
       SELECT v.id, ($2::uuid[])[1 + (v.rn + k) % 8], $1::uuid FROM v CROSS JOIN generate_series(0, 1) AS k`,
      [org.id, tags.map((tag) => tag.id)],
    );
    await sql.query(
      `${numbered}
       INSERT INTO visitor_events (organization_id, visitor_id, type, from_stage_id, to_position, to_kind, movement_status,
         from_stage_entered_at, actor_id, actor_name, created_at)
       SELECT $1::uuid, v.id, 'moved', v.stage_id, i % 5, (ARRAY['open','open','open','done','dropped'])[1 + i % 5],
              (ARRAY['avancou','retrocedeu','concluiu','encerrou'])[1 + i % 4],
              timestamptz '2026-01-01 15:00:00+00' + (i % 365) * interval '1 day' - (1 + i % 10) * interval '1 day',
              ($2::uuid[])[1 + i % 10], 'Acolhedor', timestamptz '2026-01-01 15:00:00+00' + (i % 365) * interval '1 day'
         FROM generate_series(1, ${MOVEMENTS}) AS i JOIN v ON v.rn = 1 + i % ${VISITORS}`,
      [org.id, acolhedorIds],
    );
    await sql.query(
      `INSERT INTO visitor_events (organization_id, visitor_id, type, actor_id, created_at)
       SELECT organization_id, id, 'created', responsible_id, stage_entered_at FROM visitors WHERE organization_id = $1`,
      [org.id],
    );
    await sql.query(
      `${numbered}
       INSERT INTO notes (organization_id, visitor_id, author_id, author_name, body, is_contact, channel, created_at)
       SELECT $1::uuid, v.id, ($2::uuid[])[1 + i % 10], 'Acolhedor', 'Contato ' || i, i <= ${CONTACTS},
              CASE WHEN i <= ${CONTACTS} THEN 'whatsapp' END,
              timestamptz '2026-01-02 18:00:00+00' + (i % 365) * interval '1 day'
         FROM generate_series(1, ${CONTACTS + VISITORS}) AS i JOIN v ON v.rn = 1 + i % ${VISITORS}`,
      [org.id, acolhedorIds],
    );
    const seedMs = performance.now() - seedStart;

    const gestorSession = await createSession(sql, gestor, { lastSeenAt: new Date(NOW) });
    const acolhedor = acolhedores[0];
    if (acolhedor === undefined) throw new Error('sem acolhedor');
    const acolhedorSession = await createSession(sql, acolhedor, { lastSeenAt: new Date(NOW) });

    const cases: [string, typeof gestorSession, Record<string, QueryValue>][] = [
      ['Gestor, mês', gestorSession, { preset: 'month', ref: '2026-06-15' }],
      ['Gestor, ano', gestorSession, { preset: 'year', ref: '2026-06-15' }],
      ['Gestor, ano, workflow', gestorSession, { preset: 'year', ref: '2026-06-15', workflow_id: workflows[0]?.id }],
      ['Gestor, ano, 2 tags', gestorSession, { preset: 'year', ref: '2026-06-15', tag_ids: tags.slice(0, 2).map((x) => x.id) }],
      ['Gestor, ano, Responsável', gestorSession, { preset: 'year', ref: '2026-06-15', responsible_id: acolhedor.id }],
      ['Acolhedor, ano', acolhedorSession, { preset: 'year', ref: '2026-06-15' }],
      ['Acolhedor, semana', acolhedorSession, { preset: 'week', ref: '2026-06-15' }],
    ];
    const results: Record<string, unknown> = { seedMs: Math.round(seedMs) };
    for (const [label, session, query] of cases) {
      const run = () => call<Report>('GET', '/api/reports', { session, query, deps: { now: () => NOW } });
      const firstStart = performance.now();
      await run(); // a primeira chamada também prepara os planos do PGlite
      const firstMs = performance.now() - firstStart;
      const start = performance.now();
      const res = await run();
      const ms = performance.now() - start;
      expect(res.status).toBe(200);
      expect(firstMs).toBeLessThan(29_000);
      results[label] = {
        firstMs: Math.round(firstMs),
        ms: Math.round(ms),
        participants: res.json.participants,
        movements: res.json.movementsTotal,
        contacts: res.json.contacts.total,
        bytes: res.body.length,
      };
    }
    // Parte de cada fase no relatório anual do Gestor: carga (SQL) e cálculo em memória
    const period = resolvePeriod('year', '2026-06-15');
    const bounds = periodBounds(period);
    const loadStart = performance.now();
    const data = await withTx(t().db, (tx) =>
      loadReportData(tx, {
        orgId: org.id,
        workflowId: null,
        tagIds: [],
        personId: null,
        start: bounds.start,
        end: bounds.end,
        includeUsers: true,
      }),
    );
    const loadMs = performance.now() - loadStart;
    const computeStart = performance.now();
    computeReport(data, { period }, { userId: gestor.id, orgId: org.id, role: 'gestor' }, new Date(NOW));
    const computeMs = performance.now() - computeStart;
    results['Gestor, ano: fases'] = {
      loadMs: Math.round(loadMs),
      computeMs: Math.round(computeMs),
      rows: {
        visitors: data.visitors.length,
        movements: data.movements.length,
        contacts: data.contacts.length,
        stages: data.stages.length,
        users: data.users.length,
      },
    };
    console.log(JSON.stringify({ reportsPerf: results }, null, 2));
  }, 300_000);
});
