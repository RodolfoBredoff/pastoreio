// export-v1.sql contra o schema REAL do Pastoreio no PGlite: as migrations 001, 005, 006 e 037 de
// db/migrations (as que criam organizations, users, leaders, groups e as tabelas visitor_*), lidas
// do repositório. Se a pasta visitantes/ virar um repositório separado, copie esses arquivos para
// fixtures/ e ajuste PASTOREIO_MIGRATIONS.
//
// Confere que o SQL roda inteiro, sai num JSON aceito por v1ExportSchema, só lê o que precisa e
// roda numa transação que recusa escrita.
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseV1Export, type V1Export } from './v1-export.ts';

const PASTOREIO_MIGRATIONS = new URL('../../../db/migrations/', import.meta.url);
const V1_MIGRATIONS = [
  '001_initial_schema.sql',
  '005_secretary_role.sql',
  '006_coordinator_role.sql',
  '037_visitor_workflows.sql',
];
const EXPORT_SQL = await readFile(new URL('./export-v1.sql', import.meta.url), 'utf8');

/** Comandos do export-v1.sql, sem comentários. O arquivo não tem `;` nem `--` dentro de strings. */
function statements(sql: string): string[] {
  return sql
    .replace(/--.*$/gm, '')
    .split(';')
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
}

async function pastoreioDb(): Promise<PGlite> {
  const db = await PGlite.create({ extensions: { uuid_ossp, pgcrypto } });
  for (const file of V1_MIGRATIONS) {
    const sql = await readFile(new URL(file, PASTOREIO_MIGRATIONS), 'utf8').catch(() => {
      throw new Error(`Migration do Pastoreio não encontrada: db/migrations/${file}`);
    });
    await db.exec(sql);
  }
  return db;
}

/** Roda o arquivo inteiro, como o psql, e devolve o texto da única linha que ele imprimiria. */
async function runExport(db: PGlite): Promise<string> {
  const results = await db.exec(EXPORT_SQL);
  const withRows = results.filter((r) => r.rows.length > 0);
  expect(withRows).toHaveLength(1);
  const value = (withRows[0]!.rows[0] as { export: unknown }).export;
  expect(typeof value).toBe('string');
  return value as string;
}

// Ids fixos para conferir o resultado
const ORG = '10000000-0000-4000-8000-000000000001';
const ORG_SEM_V1 = '10000000-0000-4000-8000-000000000002';
const GROUP = '20000000-0000-4000-8000-000000000001';
const COORD = '30000000-0000-4000-8000-000000000001'; // coordenador sem nada criado: entra (vira Gestor)
const LEADER = '30000000-0000-4000-8000-000000000002'; // criou card
const SECRETARY = '30000000-0000-4000-8000-000000000003'; // só moveu um card
const IDLE_LEADER = '30000000-0000-4000-8000-000000000004'; // não aparece na v1: fica fora
const OTHER_COORD = '30000000-0000-4000-8000-000000000005'; // coordenador de org sem v1: fica fora
const REMOVED_LEADER = '30000000-0000-4000-8000-000000000006'; // criou o workflow e foi removido
const WF = '40000000-0000-4000-8000-000000000001';
const WF_ARCHIVED = '40000000-0000-4000-8000-000000000002';
const S1 = '50000000-0000-4000-8000-000000000001';
const S2 = '50000000-0000-4000-8000-000000000002';
const S3 = '50000000-0000-4000-8000-000000000003';
const CARD = '60000000-0000-4000-8000-000000000001';
const CARD2 = '60000000-0000-4000-8000-000000000002';
const PASSWORD_HASH = '$2b$10$HASH-QUE-NUNCA-PODE-SAIR-NO-EXPORT';
const TRICKY = 'Zé "Aspas" \\ barra\nlinha 2\tcom tab 🙂 ação';

async function seed(db: PGlite): Promise<void> {
  await db.exec(`
    INSERT INTO organizations (id, name, created_at) VALUES
      ('${ORG}', 'Igreja da Paz', '2025-01-10 12:00:00+00'),
      ('${ORG_SEM_V1}', 'Igreja sem visitantes', '2025-02-01 12:00:00+00');
    INSERT INTO groups (id, organization_id, name, default_meeting_day, default_meeting_time)
      VALUES ('${GROUP}', '${ORG}', 'Grupo Centro', 3, '20:00');
    INSERT INTO users (id, email, password_hash) VALUES
      ('${COORD}', 'coord@example.org', '${PASSWORD_HASH}'),
      ('${LEADER}', 'lider@example.org', '${PASSWORD_HASH}'),
      ('${SECRETARY}', 'secretaria@example.org', '${PASSWORD_HASH}'),
      ('${IDLE_LEADER}', 'parado@example.org', '${PASSWORD_HASH}'),
      ('${OTHER_COORD}', 'outra@example.org', '${PASSWORD_HASH}'),
      ('${REMOVED_LEADER}', 'removido@example.org', '${PASSWORD_HASH}');
    INSERT INTO leaders (id, organization_id, group_id, full_name, email, phone, role) VALUES
      ('${COORD}', '${ORG}', NULL, 'Carla Coordenadora', 'coord@example.org', '11999990001', 'coordinator'),
      ('${LEADER}', '${ORG}', '${GROUP}', 'Lucas Líder', 'lider@example.org', '11999990002', 'leader'),
      ('${SECRETARY}', '${ORG}', '${GROUP}', 'Sara Secretária', 'secretaria@example.org', '11999990003', 'secretary'),
      ('${IDLE_LEADER}', '${ORG}', '${GROUP}', 'Pedro Parado', 'parado@example.org', '11999990004', 'leader'),
      ('${OTHER_COORD}', '${ORG_SEM_V1}', NULL, 'Olga Outra', 'outra@example.org', '11999990005', 'coordinator'),
      ('${REMOVED_LEADER}', '${ORG}', NULL, 'Rui Removido', 'removido@example.org', NULL, 'leader');

    INSERT INTO visitor_workflows (id, organization_id, name, archived_at, created_by, created_at) VALUES
      ('${WF}', '${ORG}', 'Visitantes 2026', NULL, '${REMOVED_LEADER}', '2026-01-05 10:00:00.5+00'),
      ('${WF_ARCHIVED}', '${ORG}', 'Retiro', '2026-03-20 18:30:00+00', '${COORD}', '2026-02-01 09:00:00+00');
    INSERT INTO visitor_workflow_stages (id, workflow_id, name, position, color, expected_days, kind, created_at) VALUES
      ('${S1}', '${WF}', 'Primeira visita', 0, 'blue', 3, 'open', '2026-01-05 10:00:00+00'),
      ('${S2}', '${WF}', 'Integrado', 1, 'green', NULL, 'done', '2026-01-05 10:00:00+00'),
      ('${S3}', '${WF_ARCHIVED}', 'Inscritos', 0, 'slate', NULL, 'open', '2026-02-01 09:00:00+00');
  `);
  await db.query(
    `INSERT INTO visitor_workflow_cards
       (id, organization_id, workflow_id, stage_id, group_id, full_name, phone, first_visit_date, invited_by, notes,
        stage_entered_at, created_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, '(11) 90000-0001', '2026-03-01', 'Lucas', $7,
             '2026-03-04 21:15:30.25+00', $8, '2026-03-02 00:10:00.000001+00', '2026-03-05 11:00:00+00')`,
    [CARD, ORG, WF, S2, GROUP, TRICKY, TRICKY, LEADER],
  );
  await db.exec(`
    INSERT INTO visitor_workflow_cards (id, organization_id, workflow_id, stage_id, full_name, first_visit_date,
        stage_entered_at, created_by, created_at, updated_at)
      VALUES ('${CARD2}', '${ORG}', '${WF_ARCHIVED}', '${S3}', 'Clara Visitante', '2026-02-10',
        '2026-02-10 20:00:00+00', NULL, '2026-02-10 20:00:00+00', '2026-02-10 20:00:00+00');
    INSERT INTO visitor_workflow_card_events (card_id, type, from_stage_id, to_stage_id, from_stage_name, to_stage_name, note, created_by, created_at) VALUES
      ('${CARD}', 'created', NULL, '${S1}', NULL, 'Primeira visita', NULL, '${LEADER}', '2026-03-02 00:10:00.000001+00'),
      ('${CARD}', 'note', NULL, NULL, NULL, NULL, 'Ligou; pediu "domingo".', '${LEADER}', '2026-03-03 19:00:00+00'),
      ('${CARD}', 'moved', '${S1}', '${S2}', 'Primeira visita', 'Integrado', NULL, '${SECRETARY}', '2026-03-04 21:15:30.25+00'),
      ('${CARD}', 'edited', NULL, NULL, NULL, NULL, NULL, '${LEADER}', '2026-03-05 11:00:00+00'),
      ('${CARD2}', 'created', NULL, '${S3}', NULL, 'Inscritos', NULL, NULL, '2026-02-10 20:00:00+00');
  `);
  // Remover o líder como o Pastoreio faz: users em cascata para leaders, created_by vira NULL.
  await db.exec(`DELETE FROM users WHERE id = '${REMOVED_LEADER}'`);
}

describe('export-v1.sql', () => {
  it('só tem SET, a transação somente leitura, um SELECT e o COMMIT', () => {
    const list = statements(EXPORT_SQL);
    expect(list.map((s) => s.split(' ').slice(0, 2).join(' '))).toEqual([
      "SET client_encoding",
      'BEGIN TRANSACTION',
      'SET LOCAL',
      'SET LOCAL',
      'WITH v1_orgs',
      'COMMIT',
    ]);
    expect(list[1]).toBe('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const body = list.join(';\n');
    expect(body).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|GRANT|COPY|CALL|DO)\b/i);
    expect(body).not.toMatch(/password|sessions|magic_link/i);
  });

  describe('no schema do Pastoreio', () => {
    let empty: PGlite;
    let db: PGlite;
    let text: string;
    let data: V1Export;

    beforeAll(async () => {
      [empty, db] = await Promise.all([pastoreioDb(), pastoreioDb()]);
      await seed(db);
      // O export não pode depender do fuso da sessão
      await db.exec(`SET TimeZone = 'America/Sao_Paulo'`);
      text = await runExport(db);
      data = parseV1Export(JSON.parse(text));
    });
    afterAll(async () => {
      await Promise.all([empty?.close(), db?.close()]);
    });

    it('banco sem dados da v1 gera listas vazias e contagens zero', async () => {
      const out = parseV1Export(JSON.parse(await runExport(empty)));
      expect(out.organizations).toEqual([]);
      expect(out.events).toEqual([]);
      expect(out.counts).toMatchObject({ organizations: 0, users: 0, visitors: 0, events: 0 });
    });

    it('sai numa linha só, com a transação REPEATABLE READ READ ONLY registrada', () => {
      expect(text).not.toContain('\n');
      expect(data.source).toMatchObject({
        system: 'pastoreio',
        transactionReadOnly: true,
        transactionIsolation: 'repeatable read',
      });
    });

    it('a transação terminou com COMMIT', async () => {
      const r = await db.query<{ ro: string }>(`SELECT current_setting('transaction_read_only') AS ro`);
      expect(r.rows[0]?.ro).toBe('off');
    });

    it('a transação do arquivo recusa escrita (25006)', async () => {
      const header = statements(EXPORT_SQL).slice(0, 4).join(';\n');
      await expect(db.exec(`${header};\nINSERT INTO organizations (name) VALUES ('x');\nCOMMIT;`)).rejects.toThrow(
        /read-only transaction/,
      );
      await db.exec('ROLLBACK');
      const r = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM organizations WHERE name = 'x'`);
      expect(r.rows[0]?.n).toBe(0);
    });

    it('exporta só as organizações com v1 e as pessoas que a migração usa', () => {
      expect(data.organizations).toEqual([{ id: ORG, name: 'Igreja da Paz', createdAt: '2025-01-10T12:00:00.000000Z' }]);
      expect(data.users.map((u) => u.id).sort()).toEqual([COORD, LEADER, SECRETARY].sort());
      expect(data.users.find((u) => u.id === SECRETARY)).toEqual({
        id: SECRETARY,
        organizationId: ORG,
        name: 'Sara Secretária',
        email: 'secretaria@example.org',
        role: 'secretary',
      });
      expect(data.counts.usersByRole).toEqual({ coordinator: 1, leader: 1, secretary: 1 });
    });

    it('não leva senha nem telefone de líder', () => {
      expect(text).not.toContain('HASH-QUE-NUNCA');
      expect(text).not.toContain('1199999000');
    });

    it('preserva textos com aspas, barra, quebra de linha, emoji e acentos', () => {
      const card = data.visitors.find((v) => v.id === CARD)!;
      expect(card.fullName).toBe(TRICKY);
      expect(card.notes).toBe(TRICKY);
      expect(data.events.find((e) => e.type === 'note')?.note).toBe('Ligou; pediu "domingo".');
    });

    it('datas em UTC com microssegundos, independentes do fuso da sessão', () => {
      const card = data.visitors.find((v) => v.id === CARD)!;
      expect(card).toMatchObject({
        firstVisitDate: '2026-03-01',
        stageEnteredAt: '2026-03-04T21:15:30.250000Z',
        createdAt: '2026-03-02T00:10:00.000001Z',
        updatedAt: '2026-03-05T11:00:00.000000Z',
      });
      expect(data.workflows.find((w) => w.id === WF_ARCHIVED)?.archivedAt).toBe('2026-03-20T18:30:00.000000Z');
    });

    it('copia workflows arquivados, etapas, cards e eventos com as referências da v1', () => {
      expect(data.workflows.map((w) => w.id)).toEqual([WF, WF_ARCHIVED]);
      expect(data.workflows[0]?.createdBy).toBeNull(); // líder removido
      expect(data.stages.map((s) => [s.id, s.position, s.kind, s.expectedDays])).toEqual([
        [S1, 0, 'open', 3],
        [S2, 1, 'done', null],
        [S3, 0, 'open', null],
      ]);
      expect(data.visitors.find((v) => v.id === CARD)).toMatchObject({
        organizationId: ORG,
        workflowId: WF,
        stageId: S2,
        groupId: GROUP,
        phone: '(11) 90000-0001',
        invitedBy: 'Lucas',
        createdBy: LEADER,
      });
      expect(data.events.filter((e) => e.visitorId === CARD).map((e) => [e.type, e.createdBy])).toEqual([
        ['created', LEADER],
        ['note', LEADER],
        ['moved', SECRETARY],
        ['edited', LEADER],
      ]);
      expect(data.events.find((e) => e.type === 'moved')).toMatchObject({
        fromStageId: S1,
        toStageId: S2,
        fromStageName: 'Primeira visita',
        toStageName: 'Integrado',
      });
      expect(data.counts).toMatchObject({
        organizations: 1,
        users: 3,
        workflows: 2,
        stages: 3,
        visitors: 2,
        events: 5,
        eventsByType: { created: 2, moved: 1, note: 1, edited: 1 },
      });
    });

    it('o mesmo banco gera o mesmo conteúdo (fora exportedAt)', async () => {
      const again = JSON.parse(await runExport(db)) as V1Export;
      expect({ ...again, exportedAt: '' }).toEqual({ ...data, exportedAt: '' });
    });
  });
});
