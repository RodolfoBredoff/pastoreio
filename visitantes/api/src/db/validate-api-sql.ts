// Validação, no cluster real do Aurora DSQL, do SQL que a API ganhou nas tarefas 8.3 a 11.3 e que até
// então só tinha rodado no PGlite (checkpoint da tarefa 12). Pode ser repetida. Complementa
// db/validate-dsql.ts (tarefa 2.2, o DDL), que continua igual.
//
// Etapas:
//  1. Trava de segurança, só leitura: conta as linhas de cada tabela de domínio. Qualquer linha que não
//     seja rascunho desta validação faz o script parar sem gravar nada. O script é para o cluster antes
//     de ter dados de verdade (ou para um cluster de teste).
//  2. Construções SQL: as funções reais dos repositórios, em `withTx`, com os formatos que só tinham
//     rodado no PGlite (FILTER, INSERT ... SELECT ... LIMIT $n RETURNING, DELETE ... IN (subconsulta com
//     JOIN e LIMIT $n), = ANY($1::uuid[]), to_char, octet_length, EXISTS ... OR EXISTS, ON CONFLICT ...
//     DO UPDATE, GROUP BY com LEFT JOIN).
//  3. Concorrência: duas conexões admin, cada uma com uma transação aberta, rodando as funções reais e
//     confirmando numa ordem escolhida. Confere o que o código supõe de FOR UPDATE e FOR KEY SHARE no
//     DSQL ("Concurrency control in Aurora DSQL") e o `withTx` real repetindo a transação que perdeu.
//  4. Fluxos de ponta a ponta pelo handler real da Lambda (`createHandler` com as rotas de router.ts):
//     `setDb` com um pool admin, `setSecrets` com valores aleatórios e `setMailer` que só guarda as
//     mensagens (nenhum e-mail sai). As exclusões em lotes rodam com lote de 3 linhas por transação.
//  5. Limpeza no `finally`, em lotes, com novas tentativas e conexão nova, e conferência de que toda
//     tabela de domínio voltou a 0 linhas.
//
// Rascunho: Organizações com nome começando por `__validacao_api__`, usuários com e-mail
// `...@validacao-api.invalid` (o TLD .invalid nunca entrega) e linhas de login_throttle com essa chave.
// Nada é gravado fora disso. O script não roda DDL nem migrations.
//
// Diferença em relação à Lambda: tudo entra como `admin`. O DSQL não aceita SET ROLE, então o
// `app_user` não pode ser usado daqui; os privilégios dele foram conferidos pelo catálogo na 2.2.
//
// Uso, a partir de visitantes/:
//   AWS_PROFILE=pastoreio DSQL_ENDPOINT="$(terraform -chdir=infra output -raw dsql_endpoint)" \
//     npm run db:validate-api -w @visitantes/api
//
// O script `db:validate-api` empacota este arquivo com o esbuild (o Node não resolve os imports sem
// extensão do pacote shared) e troca `import.meta.main` por `false`: o pacote inclui cli/create-org.ts,
// e o bloco de linha de comando dele não pode rodar aqui. Por isso este arquivo chama `main()` sem
// conferir `import.meta.main`.
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { registerAttempt } from '@visitantes/shared/auth/throttle';
import { todayInSaoPaulo } from '@visitantes/shared/dates';
import { emailKey } from '@visitantes/shared/email';
import { movementStatus } from '@visitantes/shared/movement';
import { nameKey } from '@visitantes/shared/names';
import type { Role } from '@visitantes/shared/policy';
import { canChangeUser, type UserChange, type UserSummary } from '@visitantes/shared/users';
import { WORKFLOW_TEMPLATE_STAGES } from '@visitantes/shared/workflow-template';
import { allowedOriginFromEnv, ORIGIN_VERIFY_HEADER } from '../auth/origin-guard.ts';
import { hashPassword, type ScryptCost } from '../auth/password.ts';
import { SESSION_COOKIE, startSession } from '../auth/session.ts';
import { createOrganization, singleConnectionDb } from '../cli/create-org.ts';
import { ERROR_MESSAGES, HttpError, httpError } from '../errors.ts';
import { createHandler } from '../handler.ts';
import { isStateChangingMethod, type HttpEvent, type HttpResult } from '../http.ts';
import type { LogEntry } from '../log.ts';
import { setMailer, type MailMessage } from '../mail/ses.ts';
import { loadThrottle, saveThrottle } from '../repos/login-throttle.ts';
import { insertNote } from '../repos/notes.ts';
import { insertInvitedUser as insertOrgUser, insertOrganization } from '../repos/organizations.ts';
import {
  deleteTagLinks,
  deleteTagRow,
  findTagIdsForTagging,
  hasTagLinks,
  insertTag,
  updateTag,
  type Tag,
} from '../repos/tags.ts';
import {
  activateInvitedUser,
  clearResponsibleBatch,
  deleteAuthTokensBatch,
  deleteSessionsBatch,
  deleteUserRow,
  findUserState,
  hasRemovalLeftovers,
  listOrgUsers,
  lockActiveGestors,
  updateUser,
} from '../repos/users.ts';
import {
  addVisitorTags,
  deleteVisitorChildren,
  deleteVisitorRow,
  findVisitorDetail,
  findVisitorRecord,
  hasVisitorChildren,
  insertVisitor,
  insertVisitorEvent,
  readActiveUserForAssignment,
  readWorkflowForVisitorWrite,
  removeVisitorTags,
} from '../repos/visitors.ts';
import {
  archiveWorkflow,
  countStageVisitors,
  countWorkflowVisitors,
  deleteChildlessHiddenVisitors,
  deleteHiddenVisitorChildren,
  deleteStageRow,
  deleteWorkflowImports,
  findStage,
  findStageForKeyShare,
  insertStage,
  insertWorkflow,
  listStages,
  listWorkflows,
  lockWorkflow,
  moveStageVisitorsBatch,
  moveVisitorToStage,
  VISITOR_CHILD_TABLES,
  type StageRecord,
  type VisitorChildTable,
} from '../repos/workflows.ts';
import { ROUTES, type Route, type RouteHandler } from '../router.ts';
import type { MeBody } from '../routes/auth.ts';
import type { BoardJson } from '../routes/board.ts';
import { createDeleteStageRoute } from '../routes/stages.ts';
import { createDeleteTagRoute } from '../routes/tags.ts';
import type { UserBody } from '../routes/users.ts';
import { createDeleteVisitorRoute, type EventJson, type NoteJson, type VisitorJson } from '../routes/visitors.ts';
import { createDeleteWorkflowRoute, type StageJson, type WorkflowJson } from '../routes/workflows.ts';
import { setSecrets, type Secrets } from '../secrets.ts';
import { connectAdmin, dsqlTargetFromEnv, type DsqlTarget } from './admin-connection.ts';
import { setDb, type Db, type DbConnection, type QueryResult, type Row, type SqlClient } from './client.ts';
import { cachedToken, connectionConfig, iamTokenSigner } from './dsql.ts';
import { withTx } from './retry.ts';

const ORG_MARK = '__validacao_api__';
const EMAIL_SUFFIX = '@validacao-api.invalid';
/** Linhas por transação nas exclusões em lotes dos fluxos (o padrão da API é 2.900). */
const SMALL_BATCH = 3;
const PASSWORD = 'Validacao-API-2026!';
const NEW_PASSWORD = 'Validacao-API-nova-2026!';
/** Custo baixo só nos usuários gravados direto (os do handler usam o custo de produção). */
const FIXTURE_COST: ScryptCost = { logN: 10, r: 8, p: 1 };
const FIRST_VISIT = '2026-12-21';

const DOMAIN_TABLES = [
  'organizations', 'users', 'auth_tokens', 'sessions', 'login_throttle', 'workflows', 'stages',
  'tags', 'visitors', 'visitor_tags', 'notes', 'visitor_events', 'imports',
] as const;
type DomainTable = (typeof DOMAIN_TABLES)[number];

// ---------------------------------------------------------------------------
// Relatório
// ---------------------------------------------------------------------------

type Status = 'ok' | 'fail' | 'info' | 'skip';
type Result = { section: string; name: string; status: Status; detail: string };
const results: Result[] = [];
const LABEL: Record<Status, string> = { ok: 'OK   ', fail: 'FALHA', info: 'INFO ', skip: 'PULO ' };
let currentSection = '';

function section(title: string): void {
  currentSection = title;
  console.log(`\n== ${title}`);
}

function report(name: string, status: Status, detail: string): void {
  results.push({ section: currentSection, name, status, detail });
  console.log(`${LABEL[status]} ${name}: ${detail}`);
}

async function check(name: string, fn: () => Promise<string>): Promise<boolean> {
  try {
    report(name, 'ok', await fn());
    return true;
  } catch (error) {
    report(name, 'fail', describeError(error));
    return false;
  }
}

function sqlState(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeError(error: unknown): string {
  const code = sqlState(error);
  return code ? `[${code}] ${errorMessage(error)}` : errorMessage(error);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what}: ausente`);
  return value;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && new Set(a).size === a.length && b.every((x) => a.includes(x));
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

// ---------------------------------------------------------------------------
// Conexões
// ---------------------------------------------------------------------------

/** `SqlClient` sobre um `pg.Client` aberto com `connectAdmin`. */
function sqlOf(client: pg.Client): SqlClient {
  return {
    async query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
      const result = await client.query<R>(text, params);
      return { rows: result.rows, rowCount: result.rowCount };
    },
  };
}

type AdminPool = {
  db: Db;
  end(): Promise<void>;
  /** BEGINs e erros 40001 vistos pelas conexões do pool (o handler e os `withTx` daqui). */
  stats: { begins: number; conflicts: number };
};

/**
 * `Db` de várias conexões admin, para o handler (duas requisições ao mesmo tempo precisam de duas
 * conexões). Conta os BEGINs e os 40001, para mostrar quantas tentativas o `withTx` fez.
 */
function adminPool(target: DsqlTarget): AdminPool {
  const pool = new pg.Pool({
    ...connectionConfig(target, 'admin', cachedToken(iamTokenSigner(target, 'admin')), 'visitantes-validate-api'),
    max: 4,
    idleTimeoutMillis: 60_000,
    connectionTimeoutMillis: 15_000,
  });
  pool.on('error', (error) => console.error(`pool admin: conexão parada caiu (${error.message})`));
  const stats = { begins: 0, conflicts: 0 };
  const db: Db = {
    async connect(): Promise<DbConnection> {
      const client = await pool.connect();
      const onError = (error: Error) => console.error(`pool admin: conexão emprestada caiu (${error.message})`);
      client.on('error', onError);
      let released = false;
      return {
        async query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
          if (text === 'BEGIN') stats.begins++;
          try {
            const result = await client.query<R>(text, params);
            return { rows: result.rows, rowCount: result.rowCount };
          } catch (error) {
            if (sqlState(error) === '40001') stats.conflicts++;
            throw error;
          }
        },
        release(destroy = false) {
          if (released) return;
          released = true;
          client.off('error', onError);
          client.release(destroy);
        },
      };
    },
  };
  return { db, stats, end: () => pool.end() };
}

/** Repete um comando avulso em conflito otimista (só na limpeza). */
async function withConflictRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (error) {
      if (sqlState(error) !== '40001' || i >= attempts) throw error;
      await new Promise((r) => setTimeout(r, 20 + Math.random() * 180));
    }
  }
}

async function rollbackQuietly(sql: SqlClient): Promise<void> {
  try {
    await sql.query('ROLLBACK');
  } catch {
    // sem transação aberta
  }
}

// Estado da execução (preenchido em `main`)
let runId = '';
let secrets: Secrets = { originVerify: '', sessionPepper: '' };
let verifyDb: Db | undefined;
let apiHandler: ((event: HttpEvent) => Promise<HttpResult>) | undefined;
const mailbox: MailMessage[] = [];
const logs: LogEntry[] = [];

/** Consulta avulsa (sem BEGIN) para preparar dados e conferir resultados. */
async function q<R extends Row = Row>(text: string, params: unknown[] = []): Promise<R[]> {
  const conn = await must(verifyDb, 'pool').connect();
  try {
    return (await conn.query<R>(text, params)).rows;
  } finally {
    conn.release();
  }
}

async function countWhere(table: string, where: string, params: unknown[]): Promise<number> {
  const rows = await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params);
  return Number(rows[0]?.n);
}

// ---------------------------------------------------------------------------
// Rascunho: trava de segurança e limpeza
// ---------------------------------------------------------------------------

type Scope = { orgs: string[]; users: string[] };

async function scratchScope(sql: SqlClient, extraOrgs: readonly string[] = []): Promise<Scope> {
  const found = await sql.query<{ id: string }>('SELECT id FROM organizations WHERE starts_with(name, $1)', [ORG_MARK]);
  const orgs = [...new Set([...extraOrgs, ...found.rows.map((r) => r.id)])];
  const users = await sql.query<{ id: string }>(
    'SELECT id FROM users WHERE organization_id = ANY($1::uuid[]) OR email_key LIKE $2',
    [orgs, `%${EMAIL_SUFFIX}`],
  );
  return { orgs, users: users.rows.map((r) => r.id) };
}

/** Filtro das linhas de rascunho de cada tabela. */
function scratchFilter(table: DomainTable, scope: Scope): { where: string; params: unknown[] } {
  switch (table) {
    case 'organizations':
      return { where: 'id = ANY($1::uuid[])', params: [scope.orgs] };
    case 'users':
      return { where: 'id = ANY($1::uuid[])', params: [scope.users] };
    case 'auth_tokens':
    case 'sessions':
      return { where: 'user_id = ANY($1::uuid[])', params: [scope.users] };
    case 'login_throttle':
      return { where: 'email_key LIKE $1', params: [`%${EMAIL_SUFFIX}`] };
    default:
      return { where: 'organization_id = ANY($1::uuid[])', params: [scope.orgs] };
  }
}

type Counts = Record<DomainTable, number>;

async function countAll(sql: SqlClient): Promise<Counts> {
  const counts = {} as Counts;
  for (const table of DOMAIN_TABLES) {
    const r = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
    counts[table] = Number(r.rows[0]?.n);
  }
  return counts;
}

/** Só leitura: linhas de cada tabela, quantas são rascunho desta validação e quantas não são. */
async function safetyGate(target: DsqlTarget): Promise<{ total: Counts; scratch: Counts }> {
  const client = await connectAdmin(target, 'visitantes-validate-api-gate');
  try {
    const sql = sqlOf(client);
    await sql.query('BEGIN READ ONLY');
    try {
      const scope = await scratchScope(sql);
      const total = await countAll(sql);
      const scratch = {} as Counts;
      for (const table of DOMAIN_TABLES) {
        const f = scratchFilter(table, scope);
        const r = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${f.where}`, f.params);
        scratch[table] = Number(r.rows[0]?.n);
      }
      return { total, scratch };
    } finally {
      await rollbackQuietly(sql);
    }
  } finally {
    await client.end();
  }
}

/** Apaga em lotes de 1.000 (bem abaixo das 3.000 linhas por transação). */
async function batchDelete(sql: SqlClient, table: string, keys: string, where: string, params: unknown[]): Promise<number> {
  let total = 0;
  for (;;) {
    const r = await withConflictRetry(() =>
      sql.query(`DELETE FROM ${table} WHERE (${keys}) IN (SELECT ${keys} FROM ${table} WHERE ${where} LIMIT 1000)`, params),
    );
    total += r.rowCount ?? 0;
    if (!r.rowCount) return total;
  }
}

/** Apaga o rascunho na ordem das chaves estrangeiras e devolve o que apagou e a contagem final. */
async function cleanup(target: DsqlTarget, createdOrgIds: readonly string[]): Promise<{ deleted: Record<string, number>; counts: Counts }> {
  const client = await connectAdmin(target, 'visitantes-validate-api-cleanup');
  try {
    const sql = sqlOf(client);
    const scope = await withConflictRetry(() => scratchScope(sql, createdOrgIds));
    const byOrg = 'organization_id = ANY($1::uuid[])';
    const deleted: Record<string, number> = {};
    deleted['visitor_tags'] = await batchDelete(sql, 'visitor_tags', 'visitor_id, tag_id', byOrg, [scope.orgs]);
    for (const table of ['notes', 'visitor_events', 'visitors', 'imports', 'stages', 'workflows', 'tags']) {
      deleted[table] = await batchDelete(sql, table, 'id', byOrg, [scope.orgs]);
    }
    deleted['auth_tokens'] = await batchDelete(sql, 'auth_tokens', 'id', 'user_id = ANY($1::uuid[])', [scope.users]);
    deleted['sessions'] = await batchDelete(sql, 'sessions', 'id', 'user_id = ANY($1::uuid[])', [scope.users]);
    deleted['users'] = await batchDelete(sql, 'users', 'id', 'id = ANY($1::uuid[])', [scope.users]);
    deleted['login_throttle'] = await batchDelete(sql, 'login_throttle', 'email_key', 'email_key LIKE $1', [`%${EMAIL_SUFFIX}`]);
    deleted['organizations'] = await batchDelete(sql, 'organizations', 'id', 'id = ANY($1::uuid[]) OR starts_with(name, $2)', [
      scope.orgs,
      ORG_MARK,
    ]);
    return { deleted, counts: await withConflictRetry(() => countAll(sql)) };
  } finally {
    await client.end();
  }
}

/** Limpeza com até 3 tentativas, cada uma com conexão nova; relata o que apagou e a contagem final. */
async function cleanupWithRetries(target: DsqlTarget, createdOrgIds: readonly string[], label: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { deleted, counts } = await cleanup(target, createdOrgIds);
      const removed = Object.entries(deleted)
        .filter(([, n]) => n > 0)
        .map(([t, n]) => `${t} ${n}`)
        .join(', ');
      const leftovers = Object.entries(counts).filter(([, n]) => n > 0);
      report(
        label,
        leftovers.length === 0 ? 'ok' : 'fail',
        `apagadas: ${removed || 'nada'}; linhas nas tabelas de domínio depois: ${
          leftovers.length === 0 ? `todas com 0 (${DOMAIN_TABLES.length} tabelas)` : json(Object.fromEntries(leftovers))
        }`,
      );
      return;
    } catch (error) {
      if (attempt >= 3) {
        report(label, 'fail', `${describeError(error)}; rode o script de novo para limpar`);
        return;
      }
      console.error(`limpeza falhou (${describeError(error)}), tentando de novo`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

// ---------------------------------------------------------------------------
// Dados de rascunho gravados direto (com as funções dos repositórios)
// ---------------------------------------------------------------------------

type Person = { id: string; name: string; email: string };
type Wf = { id: string; stages: StageRecord[] };

async function newOrg(db: Db, label: string, orgIds: string[]): Promise<string> {
  const id = await withTx(db, (tx) => insertOrganization(tx, { name: `${ORG_MARK}${runId} ${label}`, now: Date.now() }));
  orgIds.push(id);
  return id;
}

async function newUser(db: Db, orgId: string, label: string, role: Role): Promise<Person> {
  const email = `${label}-${runId}${EMAIL_SUFFIX}`;
  const name = `Validação ${label}`;
  const passwordHash = await hashPassword(PASSWORD, { cost: FIXTURE_COST });
  const now = Date.now();
  const id = await withTx(db, async (tx) => {
    const userId = await insertOrgUser(tx, { organizationId: orgId, name, email, emailKey: emailKey(email), role, now });
    if (!(await activateInvitedUser(tx, { userId, passwordHash, now }))) throw new Error('usuário não foi ativado');
    return userId;
  });
  return { id, name, email };
}

async function newWorkflow(db: Db, orgId: string, createdBy: string, name: string, stageNames: readonly string[]): Promise<Wf> {
  return withTx(db, async (tx) => {
    const now = new Date();
    const head = await insertWorkflow(tx, { orgId, name, nameKey: nameKey(name), createdBy, now });
    const stages: StageRecord[] = [];
    for (const [position, stageName] of stageNames.entries()) {
      stages.push(
        await insertStage(tx, {
          orgId,
          workflowId: head.id,
          name: stageName,
          nameKey: nameKey(stageName),
          color: 'slate',
          expectedDays: 7,
          kind: 'open',
          position,
          now,
        }),
      );
    }
    return { id: head.id, stages };
  });
}

async function newTag(db: Db, orgId: string, name: string): Promise<string> {
  return (await withTx(db, (tx) => insertTag(tx, { orgId, name, nameKey: nameKey(name), color: 'blue' }))).id;
}

async function newVisitor(
  db: Db,
  orgId: string,
  wf: Wf,
  stage: StageRecord,
  input: { name: string; createdBy: Person; responsibleId?: string | null; tagIds?: string[] },
): Promise<string> {
  return withTx(db, async (tx) => {
    const now = new Date();
    const visitorId = await insertVisitor(tx, {
      orgId,
      workflowId: wf.id,
      stageId: stage.id,
      createdBy: input.createdBy.id,
      responsibleId: input.responsibleId ?? null,
      fullName: input.name,
      phone: '11987654321',
      email: null,
      address: null,
      firstVisitDate: FIRST_VISIT,
      origin: null,
      notes: null,
      now,
    });
    await addVisitorTags(tx, { orgId, visitorId, tagIds: input.tagIds ?? [] });
    await insertVisitorEvent(tx, {
      orgId,
      visitorId,
      type: 'created',
      origin: 'manual',
      toStageId: stage.id,
      toStageName: stage.name,
      toPosition: stage.position,
      toKind: stage.kind,
      actorId: input.createdBy.id,
      actorName: input.createdBy.name,
      now,
    });
    return visitorId;
  });
}

// ---------------------------------------------------------------------------
// 2. Construções SQL
// ---------------------------------------------------------------------------

async function runConstructs(db: Db, orgIds: string[]): Promise<void> {
  section('Construções SQL (funções reais dos repositórios, em withTx)');
  const orgId = await newOrg(db, 'Construcoes', orgIds);
  const gestor = await newUser(db, orgId, 'construcoes-gestor', 'gestor');
  const acolhedor = await newUser(db, orgId, 'construcoes-acolhedor', 'acolhedor');
  const wf = await newWorkflow(db, orgId, gestor.id, 'Construções', ['Origem', 'Destino']);
  const origin = must(wf.stages[0], 'etapa Origem');
  const destination = must(wf.stages[1], 'etapa Destino');
  const tagA = await newTag(db, orgId, 'Construção A');
  const tagB = await newTag(db, orgId, 'Construção B');
  const visitors: string[] = [];
  for (let i = 1; i <= 3; i++) {
    visitors.push(
      await newVisitor(db, orgId, wf, origin, { name: `Construção ${i}`, createdBy: gestor, responsibleId: acolhedor.id, tagIds: [tagA] }),
    );
  }
  const [v1, v2, v3] = [must(visitors[0], 'v1'), must(visitors[1], 'v2'), must(visitors[2], 'v3')];
  const target1 = { orgId, visitorId: v1 };
  const wfTarget = { orgId, workflowId: wf.id };

  await check("to_char(first_visit_date, 'YYYY-MM-DD') (findVisitorRecord com FOR KEY SHARE, findVisitorDetail)", async () => {
    const record = await withTx(db, (tx) => findVisitorRecord(tx, target1, { forKeyShare: true }));
    const detail = await withTx(db, (tx) => findVisitorDetail(tx, target1));
    assert(record?.firstVisitDate === FIRST_VISIT && detail?.firstVisitDate === FIRST_VISIT, `lido ${record?.firstVisitDate} e ${detail?.firstVisitDate}`);
    return `'${FIRST_VISIT}' nas duas leituras`;
  });

  await check('SELECT ... id = ANY($2::uuid[]) FOR KEY SHARE (findTagIdsForTagging)', async () => {
    const found = await withTx(db, (tx) => findTagIdsForTagging(tx, { orgId, tagIds: [tagA, tagB, randomUUID()] }));
    assert(sameSet(found, [tagA, tagB]), `devolveu ${json(found)}`);
    return 'devolveu as 2 tags da organização e ignorou o id inexistente';
  });

  await check('INSERT ... SELECT FROM unnest($3::uuid[]) e DELETE ... tag_id = ANY($3::uuid[]) (addVisitorTags, removeVisitorTags)', async () => {
    const added = await withTx(db, (tx) => addVisitorTags(tx, { ...target1, tagIds: [tagB] }));
    const removed = await withTx(db, (tx) => removeVisitorTags(tx, { ...target1, tagIds: [tagB, randomUUID()] }));
    assert(added === 1 && removed === 1, `gravou ${added}, apagou ${removed}`);
    return '1 vínculo gravado e 1 apagado';
  });

  await check('count(*) FILTER (WHERE visible) e FILTER (WHERE NOT visible) (countWorkflowVisitors)', async () => {
    await q('UPDATE visitors SET visible = false WHERE id = $1', [v3]);
    const counts = await withTx(db, (tx) => countWorkflowVisitors(tx, wfTarget));
    await q('UPDATE visitors SET visible = true WHERE id = $1', [v3]);
    assert(counts.visible === 2 && counts.hidden === 1, json(counts));
    return `visible ${counts.visible}, hidden ${counts.hidden}`;
  });

  await check('INSERT ... SELECT ... ORDER BY v.id LIMIT $14 RETURNING e UPDATE ... id = ANY($3::uuid[]) (moveStageVisitorsBatch, lote de 2)', async () => {
    const before = new Map(
      (await q<{ id: string; at: Date }>('SELECT id, stage_entered_at AS at FROM visitors WHERE id = ANY($1::uuid[])', [visitors])).map((r) => [
        r.id,
        r.at.getTime(),
      ]),
    );
    const move = () =>
      withTx(db, (tx) =>
        moveStageVisitorsBatch(tx, {
          orgId,
          workflowId: wf.id,
          from: origin,
          to: destination,
          status: movementStatus(origin, destination),
          actorId: gestor.id,
          actorName: gestor.name,
          now: new Date(),
          limit: 2,
        }),
      );
    const counts = [await move(), await move(), await move()];
    assert(counts.join(',') === '2,1,0', `lotes ${counts.join(', ')}`);
    const events = await q<{ visitor_id: string; status: string; from_at: Date; from_position: number; to_position: number }>(
      `SELECT visitor_id, movement_status AS status, from_stage_entered_at AS from_at, from_position, to_position
         FROM visitor_events WHERE organization_id = $1 AND type = 'moved'`,
      [orgId],
    );
    assert(events.length === 3, `${events.length} eventos moved`);
    for (const e of events) {
      assert(
        e.status === 'avancou' && e.from_position === 0 && e.to_position === 1 && e.from_at.getTime() === before.get(e.visitor_id),
        `evento ${json(e)}`,
      );
    }
    const moved = await countWhere('visitors', 'stage_id = $1', [destination.id]);
    assert(moved === 3, `${moved} visitantes no destino`);
    return 'lotes de 2, 1 e 0; 3 eventos moved (avancou, posições 0→1, from_stage_entered_at = stage_entered_at anterior)';
  });

  await check('DELETE ... WHERE (visitor_id, tag_id) IN (SELECT ... LIMIT $3) (deleteTagLinks com lote de 2, hasTagLinks, deleteTagRow)', async () => {
    const target = { orgId, tagId: tagA };
    const del = () => withTx(db, (tx) => deleteTagLinks(tx, { ...target, limit: 2 }));
    const counts = [await del(), await del(), await del()];
    const has = await withTx(db, (tx) => hasTagLinks(tx, target));
    const deleted = await withTx(db, (tx) => deleteTagRow(tx, target));
    assert(counts.join(',') === '2,1,0' && !has && deleted, `lotes ${counts.join(', ')}, hasTagLinks ${has}, tag apagada ${deleted}`);
    return 'lotes de 2, 1 e 0 vínculos; hasTagLinks false; tag apagada';
  });

  await check('octet_length + LIMIT 2900 + UPDATE ... id = ANY($4::uuid[]) (clearResponsibleBatch); EXISTS ... OR EXISTS (hasRemovalLeftovers)', async () => {
    const scope = { orgId, userId: acolhedor.id };
    const pendingBefore = await withTx(db, (tx) => hasRemovalLeftovers(tx, scope));
    const batch = await withTx(db, (tx) => clearResponsibleBatch(tx, { ...scope, now: Date.now() }));
    const pendingAfter = await withTx(db, (tx) => hasRemovalLeftovers(tx, scope));
    assert(pendingBefore && batch.count === 3 && !batch.more && !pendingAfter, `antes ${pendingBefore}, lote ${json(batch)}, depois ${pendingAfter}`);
    return `pendência antes: sim; lote: ${batch.count} visitantes (more=${batch.more}); pendência depois: não`;
  });

  await check('LEFT JOIN sessions + max() + GROUP BY (listOrgUsers); DELETE ... id IN (SELECT ... LIMIT 2900) (deleteSessionsBatch, deleteAuthTokensBatch)', async () => {
    await withTx(db, (tx) => startSession(tx, { userId: gestor.id, pepper: secrets.sessionPepper, now: Date.now() }));
    const users = await withTx(db, (tx) => listOrgUsers(tx, orgId));
    const g = users.find((u) => u.id === gestor.id);
    const a = users.find((u) => u.id === acolhedor.id);
    assert(users.length === 2 && g?.lastSeenAt != null && a !== undefined && a.lastSeenAt === null, json(users));
    const sessions = await withTx(db, (tx) => deleteSessionsBatch(tx, gestor.id));
    const tokens = await withTx(db, (tx) => deleteAuthTokensBatch(tx, gestor.id));
    assert(sessions.count === 1 && !sessions.more && tokens.count === 0, `sessões ${json(sessions)}, tokens ${json(tokens)}`);
    return 'last_seen_at do Gestor preenchido e do Acolhedor nulo; 1 sessão apagada, 0 tokens';
  });

  await check('octet_length e LIMIT $3 nas notas, DELETE ... id IN (SELECT ... LIMIT $3), EXISTS ... OR EXISTS (deleteVisitorChildren, hasVisitorChildren, deleteVisitorRow)', async () => {
    for (let i = 0; i < 3; i++) {
      await withTx(db, (tx) =>
        insertNote(tx, {
          orgId,
          visitorId: v1,
          authorId: gestor.id,
          authorName: gestor.name,
          body: `Nota ${i}`,
          isContact: i === 0,
          channel: i === 0 ? 'whatsapp' : null,
          now: new Date(),
        }),
      );
    }
    const del = (table: VisitorChildTable) => withTx(db, (tx) => deleteVisitorChildren(tx, { ...target1, table, limit: 2 }));
    const notes = [await del('notes'), await del('notes'), await del('notes')];
    // v1: evento created (fixture) e moved (lote acima)
    const events = [await del('visitor_events'), await del('visitor_events')];
    const tags = await del('visitor_tags');
    const has = await withTx(db, (tx) => hasVisitorChildren(tx, target1));
    const deleted = await withTx(db, (tx) => deleteVisitorRow(tx, target1));
    assert(
      notes.join(',') === '2,1,0' && events.join(',') === '2,0' && tags === 0 && !has && deleted,
      `notas ${notes.join(', ')}, eventos ${events.join(', ')}, tags ${tags}, filhos ${has}, apagado ${deleted}`,
    );
    return 'notas em lotes de 2, 1 e 0; eventos 2 e 0; sem filhos; visitante apagado';
  });

  await check('DELETE ... IN (SELECT ... JOIN visitors ... LIMIT $3), NOT EXISTS e imports (deleteHiddenVisitorChildren, deleteChildlessHiddenVisitors, deleteWorkflowImports)', async () => {
    const importId = must(
      (
        await q<{ id: string }>(
          `INSERT INTO imports (organization_id, workflow_id, stage_id, created_by, status, total_rows)
           VALUES ($1, $2, $3, $4, 'failed', 1) RETURNING id`,
          [orgId, wf.id, origin.id, gestor.id],
        )
      )[0]?.id,
      'import',
    );
    await q('UPDATE visitors SET visible = false, import_id = $2 WHERE id = $1', [v2, importId]);
    await withTx(db, (tx) => addVisitorTags(tx, { orgId, visitorId: v2, tagIds: [tagB] }));
    for (let i = 0; i < 3; i++) {
      await withTx(db, (tx) =>
        insertNote(tx, { orgId, visitorId: v2, authorId: gestor.id, authorName: gestor.name, body: `Oculta ${i}`, isContact: false, channel: null, now: new Date() }),
      );
    }
    await withTx(db, (tx) =>
      insertVisitorEvent(tx, { orgId, visitorId: v2, type: 'edited', origin: 'manual', actorId: gestor.id, actorName: gestor.name, now: new Date() }),
    );
    const drain = async (fn: (tx: SqlClient) => Promise<number>): Promise<number[]> => {
      const counts: number[] = [];
      for (;;) {
        const n = await withTx(db, fn);
        counts.push(n);
        if (n < 2) return counts;
      }
    };
    const tags = await drain((tx) => deleteHiddenVisitorChildren(tx, { ...wfTarget, table: 'visitor_tags', limit: 2 }));
    const notes = await drain((tx) => deleteHiddenVisitorChildren(tx, { ...wfTarget, table: 'notes', limit: 2 }));
    const events = await drain((tx) => deleteHiddenVisitorChildren(tx, { ...wfTarget, table: 'visitor_events', limit: 2 }));
    const hidden = await drain((tx) => deleteChildlessHiddenVisitors(tx, { ...wfTarget, limit: 2 }));
    const imports = await drain((tx) => deleteWorkflowImports(tx, { ...wfTarget, limit: 2 }));
    const left = await withTx(db, (tx) => countWorkflowVisitors(tx, wfTarget));
    const detail = `tags ${tags.join('/')}, notas ${notes.join('/')}, eventos ${events.join('/')}, visitantes ${hidden.join('/')}, imports ${imports.join('/')}`;
    assert(
      tags.join(',') === '1' &&
        notes.join(',') === '2,1' &&
        events.join(',') === '2,1' &&
        hidden.join(',') === '1' &&
        imports.join(',') === '1' &&
        left.visible === 1 &&
        left.hidden === 0,
      `${detail}; sobrou ${json(left)}`,
    );
    return `${detail}; sobrou só o visitante publicado`;
  });

  await check('INSERT ... ON CONFLICT (email_key) DO UPDATE com jsonb, SELECT ... FOR UPDATE e DELETE do estado vazio (saveThrottle, loadThrottle)', async () => {
    const key = `construcoes-throttle-${runId}${EMAIL_SUFFIX}`;
    const t0 = Date.now();
    await withTx(db, (tx) => saveThrottle(tx, key, { failures: [t0 - 2000, t0 - 1000], blockedUntil: null }));
    await withTx(db, (tx) => saveThrottle(tx, key, { failures: [t0 - 2000, t0 - 1000, t0], blockedUntil: t0 + 900_000 }));
    const loaded = await withTx(db, (tx) => loadThrottle(tx, key));
    assert(loaded.failures.length === 3 && loaded.failures[2] === t0 && loaded.blockedUntil === t0 + 900_000, json(loaded));
    await withTx(db, (tx) => saveThrottle(tx, key, { failures: [], blockedUntil: null }));
    const rows = await countWhere('login_throttle', 'email_key = $1', [key]);
    assert(rows === 0, `${rows} linhas depois do estado vazio`);
    return 'INSERT, UPDATE pelo ON CONFLICT (3 falhas e blocked_until lidos de volta em ms exatos) e DELETE';
  });

  await check('unique_slot = id::text, COALESCE(archived_at, $3) e ORDER BY (archived_at IS NOT NULL) (archiveWorkflow, listWorkflows)', async () => {
    const other = await newWorkflow(db, orgId, gestor.id, 'Arquivável', ['Única']);
    const otherTarget = { orgId, workflowId: other.id };
    const first = new Date();
    await withTx(db, (tx) => archiveWorkflow(tx, otherTarget, first));
    await withTx(db, (tx) => archiveWorkflow(tx, otherTarget, new Date(first.getTime() + 60_000)));
    const list = await withTx(db, (tx) => listWorkflows(tx, orgId));
    const slot = (await q<{ slot: string }>('SELECT unique_slot AS slot FROM workflows WHERE id = $1', [other.id]))[0]?.slot;
    assert(
      list.length === 2 &&
        list[0]?.id === wf.id &&
        list[1]?.id === other.id &&
        list[1]?.archivedAt?.getTime() === first.getTime() &&
        list[1]?.stages.length === 1 &&
        slot === other.id,
      `lista ${json(list.map((w) => [w.id, w.archivedAt]))}, unique_slot ${slot}`,
    );
    return 'unique_slot virou o id; o segundo arquivamento manteve a data do primeiro; o ativo vem antes do arquivado';
  });
}

// ---------------------------------------------------------------------------
// 3. Concorrência
// ---------------------------------------------------------------------------

type TxOutcome = { ok: true } | { ok: false; code: string | undefined; message: string; at: 'comando' | 'COMMIT' };

/**
 * Abre uma transação em cada conexão (as duas com snapshot do BEGIN), roda `stepA` em `a` e `stepB`
 * em `b` e confirma primeiro `first` e depois a outra. Erro num passo deixa aquela transação de fora.
 */
async function race(
  conns: { a: SqlClient; b: SqlClient },
  stepA: (tx: SqlClient) => Promise<void>,
  stepB: (tx: SqlClient) => Promise<void>,
  first: 'a' | 'b',
): Promise<{ a: TxOutcome; b: TxOutcome }> {
  const out: { a?: TxOutcome; b?: TxOutcome } = {};
  const fail = (error: unknown, at: 'comando' | 'COMMIT'): TxOutcome => ({ ok: false, code: sqlState(error), message: errorMessage(error), at });
  await conns.a.query('BEGIN');
  await conns.b.query('BEGIN');
  try {
    try {
      await stepA(conns.a);
    } catch (error) {
      out.a = fail(error, 'comando');
    }
    try {
      await stepB(conns.b);
    } catch (error) {
      out.b = fail(error, 'comando');
    }
    for (const side of first === 'a' ? (['a', 'b'] as const) : (['b', 'a'] as const)) {
      if (out[side] !== undefined) continue;
      try {
        await conns[side].query('COMMIT');
        out[side] = { ok: true };
      } catch (error) {
        out[side] = fail(error, 'COMMIT');
      }
    }
  } finally {
    await rollbackQuietly(conns.a);
    await rollbackQuietly(conns.b);
  }
  return { a: must(out.a, 'resultado de T1'), b: must(out.b, 'resultado de T2') };
}

function outcomeText(o: TxOutcome): string {
  return o.ok ? 'confirmou' : `${o.code ?? 'sem SQLSTATE'} no ${o.at} ("${o.message}")`;
}

function expectOk(o: TxOutcome, who: string): void {
  if (!o.ok) throw new Error(`${who}: esperava confirmar, mas recebeu ${outcomeText(o)}`);
}

function expectConflict(o: TxOutcome, who: string): string {
  if (o.ok) throw new Error(`${who}: confirmou, mas esperava 40001`);
  if (o.code !== '40001') throw new Error(`${who}: recebeu ${outcomeText(o)}, mas esperava 40001`);
  return `${who} recebeu ${outcomeText(o)}`;
}

/** Ponto de encontro de duas transações (só na primeira tentativa), com prazo para não travar. */
function rendezvous(parties: number, timeoutMs = 20_000): () => Promise<void> {
  let arrived = 0;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return () => {
    arrived++;
    if (arrived >= parties) open();
    return Promise.race([
      gate,
      new Promise<void>((_, reject) => setTimeout(() => reject(new Error('a outra transação não chegou ao ponto de encontro')), timeoutMs).unref()),
    ]);
  };
}

function settledText(r: PromiseSettledResult<unknown>): string {
  if (r.status === 'fulfilled') return 'confirmou';
  const e = r.reason;
  return e instanceof HttpError ? `HTTP ${e.status} ("${e.message}")` : describeError(e);
}

async function runConcurrency(pool: AdminPool, A: SqlClient, B: SqlClient, orgIds: string[]): Promise<void> {
  section('Concorrência (duas conexões admin, funções reais dos repositórios)');
  const db = pool.db;
  const conns = { a: A, b: B };
  const orgId = await newOrg(db, 'Concorrencia', orgIds);
  const g1 = await newUser(db, orgId, 'cc-gestor-1', 'gestor');
  const g2 = await newUser(db, orgId, 'cc-gestor-2', 'gestor');
  const u = await newUser(db, orgId, 'cc-acolhedor', 'acolhedor');
  const u2 = await newUser(db, orgId, 'cc-acolhedor-removido', 'acolhedor');
  const wf = await newWorkflow(db, orgId, g1.id, 'Concorrência', ['Etapa A', 'Etapa B', 'Vazia 1', 'Vazia 2']);
  const [s0, , empty1, empty2] = [
    must(wf.stages[0], 'Etapa A'),
    must(wf.stages[1], 'Etapa B'),
    must(wf.stages[2], 'Vazia 1'),
    must(wf.stages[3], 'Vazia 2'),
  ];
  const wfArchive = await newWorkflow(db, orgId, g1.id, 'Arquivamento', ['Única']);
  const tagX = await newTag(db, orgId, 'Excluída');
  const tagC = await newTag(db, orgId, 'Cor');
  const vs: string[] = [];
  for (let i = 1; i <= 5; i++) vs.push(await newVisitor(db, orgId, wf, s0, { name: `Concorrente ${i}`, createdBy: g1 }));
  const [v1, v2, v3, v4, v5] = vs.map((v, i) => must(v, `visitante ${i + 1}`)) as [string, string, string, string, string];
  const now = () => Date.now();

  const activeGestors = async (): Promise<string[]> =>
    (await q<{ id: string }>("SELECT id FROM users WHERE organization_id = $1 AND role = 'gestor' AND status = 'active'", [orgId])).map((r) => r.id);
  const setRole = async (userId: string, role: Role, status: 'active' | 'deactivated' = 'active') => {
    await withTx(db, async (tx) => {
      const s = must(await findUserState(tx, { orgId, userId }), 'usuário');
      await updateUser(tx, { orgId, userId, name: s.name, phone: s.phone, role, status, now: now() });
    });
  };
  const restoreGestors = async () => {
    await setRole(g1.id, 'gestor');
    await setRole(g2.id, 'gestor');
  };

  /** Passo da regra do último Gestor, como routes/users.ts: lê os Gestores ativos e rebaixa o alvo. */
  const demote = async (tx: SqlClient, targetId: string, read: 'for-update' | 'plain'): Promise<number> => {
    const current = must(await findUserState(tx, { orgId, userId: targetId }), 'alvo');
    const gestors: UserSummary[] =
      read === 'for-update'
        ? await lockActiveGestors(tx, orgId)
        : (
            await tx.query<{ id: string }>("SELECT id FROM users WHERE organization_id = $1 AND role = 'gestor' AND status = 'active'", [orgId])
          ).rows.map((r) => ({ id: r.id, role: 'gestor' as const, status: 'active' as const }));
    const change: UserChange = { kind: 'update', userId: targetId, role: 'acolhedor', status: 'active' };
    if (!canChangeUser(gestors, change)) throw httpError.conflict(ERROR_MESSAGES.gestorRequired);
    await updateUser(tx, { orgId, userId: targetId, name: current.name, phone: current.phone, role: 'acolhedor', status: current.status, now: now() });
    return gestors.length;
  };

  // (a) -----------------------------------------------------------------------------------------
  await check('(a) Gestores ativos com SELECT ... FOR UPDATE (lockActiveGestors) e UPDATE de linhas diferentes: o segundo COMMIT recebe 40001', async () => {
    let seenA = 0;
    let seenB = 0;
    const r = await race(
      conns,
      async (tx) => {
        seenA = await demote(tx, g2.id, 'for-update');
      },
      async (tx) => {
        seenB = await demote(tx, g1.id, 'for-update');
      },
      'a',
    );
    expectOk(r.a, 'T1 (G1 rebaixa G2)');
    const conflict = expectConflict(r.b, 'T2 (G2 rebaixa G1)');
    const left = await activeGestors();
    assert(left.length === 1 && left[0] === g1.id, `Gestores ativos no fim: ${json(left)}`);
    return `as duas leram ${seenA} e ${seenB} Gestores ativos; T1 confirmou; ${conflict}; sobrou 1 Gestor ativo`;
  });
  await restoreGestors();

  {
    let detail = '';
    try {
      const r = await race(conns, (tx) => demote(tx, g2.id, 'plain').then(() => {}), (tx) => demote(tx, g1.id, 'plain').then(() => {}), 'a');
      const left = await activeGestors();
      detail = `sem FOR UPDATE: T1 ${outcomeText(r.a)}, T2 ${outcomeText(r.b)}; Gestores ativos no fim: ${left.length}${
        left.length === 0 ? ' (write skew: é o FOR UPDATE que protege a regra)' : ''
      }`;
    } catch (error) {
      detail = describeError(error);
    }
    report('(a) Controle: a mesma corrida com SELECT comum', 'info', detail);
  }
  await restoreGestors();

  await check('(a) withTx real: rebaixamentos simultâneos; o perdedor repete, vê 1 Gestor ativo e recebe 409', async () => {
    const meet = rendezvous(2);
    const attempts = { t1: 0, t2: 0 };
    const run = (sql: SqlClient, key: 't1' | 't2', targetId: string) =>
      withTx(singleConnectionDb(sql), async (tx) => {
        attempts[key]++;
        const current = must(await findUserState(tx, { orgId, userId: targetId }), 'alvo');
        const gestors = await lockActiveGestors(tx, orgId);
        if (attempts[key] === 1) await meet();
        const change: UserChange = { kind: 'update', userId: targetId, role: 'acolhedor', status: 'active' };
        if (!canChangeUser(gestors, change)) throw httpError.conflict(ERROR_MESSAGES.gestorRequired);
        await updateUser(tx, { orgId, userId: targetId, name: current.name, phone: current.phone, role: 'acolhedor', status: current.status, now: now() });
      });
    const [r1, r2] = await Promise.allSettled([run(A, 't1', g2.id), run(B, 't2', g1.id)]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled').length;
    const refused = [r1, r2].filter((r) => r.status === 'rejected' && r.reason instanceof HttpError && r.reason.status === 409).length;
    const left = await activeGestors();
    const detail = `T1 ${settledText(r1)} em ${attempts.t1} tentativa(s); T2 ${settledText(r2)} em ${attempts.t2} tentativa(s); Gestores ativos no fim: ${left.length}`;
    assert(fulfilled === 1 && refused === 1 && attempts.t1 + attempts.t2 === 3 && left.length === 1, detail);
    return detail;
  });
  await restoreGestors();

  await check('(a) Handler real: dois PATCH /api/users/:id simultâneos, cada Gestor rebaixando o outro', async () => {
    const sessionFor = async (userId: string) => {
      const started = await withTx(db, (tx) => startSession(tx, { userId, pepper: secrets.sessionPepper, now: now() }));
      return cookieToken(started.setCookie);
    };
    const s1 = await sessionFor(g1.id);
    const s2 = await sessionFor(g2.id);
    const begins = pool.stats.begins;
    const conflicts = pool.stats.conflicts;
    const [r1, r2] = await Promise.all([
      api<{ error?: string }>('PATCH', `/api/users/${g2.id}`, { session: s1, body: { role: 'acolhedor' } }),
      api<{ error?: string }>('PATCH', `/api/users/${g1.id}`, { session: s2, body: { role: 'acolhedor' } }),
    ]);
    const left = await activeGestors();
    const statuses = [r1.status, r2.status].sort();
    const detail = `respostas ${r1.status} e ${r2.status}; ${pool.stats.begins - begins} BEGINs e ${
      pool.stats.conflicts - conflicts
    } erro(s) 40001 no pool; Gestores ativos no fim: ${left.length}`;
    assert(statuses[0] === 200 && (statuses[1] === 409 || statuses[1] === 403) && left.length === 1, `${detail} ${r1.errorLog} ${r2.errorLog}`);
    return detail;
  });
  await restoreGestors();

  // (b) -----------------------------------------------------------------------------------------
  const tagStep = (visitorId: string, tagId: string) => async (tx: SqlClient) => {
    const found = await findTagIdsForTagging(tx, { orgId, tagIds: [tagId] });
    assert(found.length === 1, 'a tag não foi encontrada');
    await addVisitorTags(tx, { orgId, visitorId, tagIds: [tagId] });
  };
  const deleteTagStep = (tagId: string) => async (tx: SqlClient) => {
    const target = { orgId, tagId };
    await deleteTagLinks(tx, { ...target, limit: 100 });
    assert(!(await hasTagLinks(tx, target)), 'sobrou vínculo no snapshot');
    assert(await deleteTagRow(tx, target), 'a tag não foi apagada');
  };

  await check('(b) FOR KEY SHARE na tag (aplicar a tag) × DELETE da tag; a aplicação confirma primeiro: a exclusão recebe 40001', async () => {
    const r = await race(conns, tagStep(v1, tagX), deleteTagStep(tagX), 'a');
    expectOk(r.a, 'T1 (aplica a tag)');
    const conflict = expectConflict(r.b, 'T2 (exclui a tag)');
    const tagRows = await countWhere('tags', 'id = $1', [tagX]);
    const links = await countWhere('visitor_tags', 'tag_id = $1', [tagX]);
    assert(tagRows === 1 && links === 1, `tag ${tagRows}, vínculos ${links}`);
    return `T1 confirmou; ${conflict}; a tag continua com o vínculo novo`;
  });

  await check('(b) FOR KEY SHARE na tag × DELETE da tag; a exclusão confirma primeiro: a aplicação recebe 40001 (sem vínculo órfão)', async () => {
    const r = await race(conns, tagStep(v2, tagX), deleteTagStep(tagX), 'b');
    expectOk(r.b, 'T2 (exclui a tag)');
    const conflict = expectConflict(r.a, 'T1 (aplica a tag)');
    const tagRows = await countWhere('tags', 'id = $1', [tagX]);
    const links = await countWhere('visitor_tags', 'tag_id = $1', [tagX]);
    assert(tagRows === 0 && links === 0, `tag ${tagRows}, vínculos ${links}`);
    return `T2 confirmou; ${conflict}; nenhum vínculo aponta para a tag apagada`;
  });

  await check('(b) FOR KEY SHARE na tag × mudar só a cor (coluna comum): sem conflito', async () => {
    const r = await race(
      conns,
      tagStep(v1, tagC),
      async (tx) => {
        assert((await updateTag(tx, { orgId, tagId: tagC, color: 'green' })) !== null, 'tag sumiu');
      },
      'b',
    );
    expectOk(r.b, 'T2 (muda a cor)');
    expectOk(r.a, 'T1 (aplica a tag)');
    return 'as duas confirmaram';
  });

  await check('(b) FOR KEY SHARE na tag × renomear (name_key é coluna da UNIQUE): a aplicação recebe 40001', async () => {
    const r = await race(
      conns,
      tagStep(v2, tagC),
      async (tx) => {
        assert((await updateTag(tx, { orgId, tagId: tagC, name: { name: 'Cor renomeada', nameKey: 'cor renomeada' } })) !== null, 'tag sumiu');
      },
      'b',
    );
    expectOk(r.b, 'T2 (renomeia)');
    return `T2 confirmou; ${expectConflict(r.a, 'T1 (aplica a tag)')}`;
  });

  // (c) -----------------------------------------------------------------------------------------
  const assignStep = (userId: string) => async (tx: SqlClient) => {
    const user = await readActiveUserForAssignment(tx, { orgId, userId });
    assert(user !== null, 'Responsável não está ativo no snapshot');
    await insertVisitor(tx, {
      orgId,
      workflowId: wf.id,
      stageId: s0.id,
      createdBy: g1.id,
      responsibleId: userId,
      fullName: 'Com Responsável',
      phone: null,
      email: null,
      address: null,
      firstVisitDate: FIRST_VISIT,
      origin: null,
      notes: null,
      now: new Date(),
    });
  };
  const deactivateStep = (userId: string) => async (tx: SqlClient) => {
    const s = must(await findUserState(tx, { orgId, userId }), 'usuário');
    assert(await updateUser(tx, { orgId, userId, name: s.name, phone: s.phone, role: s.role, status: 'deactivated', now: now() }), 'não atualizou');
  };

  for (const first of ['a', 'b'] as const) {
    await check(
      `(c) FOR KEY SHARE no usuário (readActiveUserForAssignment) × UPDATE de status (coluna comum), ${
        first === 'a' ? 'o cadastro' : 'a desativação'
      } confirma primeiro: sem conflito`,
      async () => {
        const r = await race(conns, assignStep(u.id), deactivateStep(u.id), first);
        expectOk(r.a, 'T1 (cadastro com Responsável)');
        expectOk(r.b, 'T2 (desativa o Responsável)');
        const assigned = await countWhere('visitors', 'responsible_id = $1', [u.id]);
        return `as duas confirmaram; visitantes com esse Responsável: ${assigned}`;
      },
    );
    await setRole(u.id, 'acolhedor', 'active');
  }

  await check('(c) FOR KEY SHARE no usuário × DELETE do usuário (fim da remoção): o cadastro recebe 40001', async () => {
    const r = await race(
      conns,
      assignStep(u2.id),
      async (tx) => {
        assert(await deleteUserRow(tx, { orgId, userId: u2.id }), 'usuário não foi apagado');
      },
      'b',
    );
    expectOk(r.b, 'T2 (apaga o usuário)');
    const conflict = expectConflict(r.a, 'T1 (cadastro com Responsável)');
    const orphans = await countWhere('visitors', 'responsible_id = $1', [u2.id]);
    assert(orphans === 0, `${orphans} visitantes apontam para o usuário apagado`);
    return `T2 confirmou; ${conflict}; nenhum visitante aponta para o usuário apagado`;
  });

  // (d) -----------------------------------------------------------------------------------------
  const failStep = (key: string) => async (tx: SqlClient) => {
    const state = await loadThrottle(tx, key);
    await saveThrottle(tx, key, registerAttempt(state, now(), false));
  };
  const failuresOf = async (key: string): Promise<number | null> => {
    const rows = await q<{ n: number }>('SELECT jsonb_array_length(failures) AS n FROM login_throttle WHERE email_key = $1', [key]);
    return rows[0] === undefined ? null : rows[0].n;
  };

  await check('(d) login_throttle com linha: dois logins com SELECT ... FOR UPDATE e upsert; o segundo COMMIT recebe 40001', async () => {
    const key = `cc-throttle-existente-${runId}${EMAIL_SUFFIX}`;
    await withTx(db, (tx) => saveThrottle(tx, key, { failures: [now() - 1000], blockedUntil: null }));
    const r = await race(conns, failStep(key), failStep(key), 'a');
    expectOk(r.a, 'T1');
    const conflict = expectConflict(r.b, 'T2');
    const n = await failuresOf(key);
    assert(n === 2, `${n} falhas gravadas`);
    return `T1 confirmou; ${conflict}; 2 falhas gravadas (a de T2 não sobrescreveu)`;
  });

  await check('(d) login_throttle sem linha: dois logins inserem a mesma chave pelo ON CONFLICT; o segundo COMMIT recebe 40001', async () => {
    const key = `cc-throttle-novo-${runId}${EMAIL_SUFFIX}`;
    const r = await race(conns, failStep(key), failStep(key), 'a');
    expectOk(r.a, 'T1');
    const conflict = expectConflict(r.b, 'T2');
    const n = await failuresOf(key);
    assert(n === 1, `${n} falhas gravadas`);
    return `T1 confirmou; ${conflict}; 1 falha gravada`;
  });

  await check('(d) withTx real: duas falhas de login simultâneas no mesmo e-mail; a perdedora repete e as duas contam', async () => {
    const key = `cc-throttle-withtx-${runId}${EMAIL_SUFFIX}`;
    const meet = rendezvous(2);
    const attempts = { t1: 0, t2: 0 };
    const run = (sql: SqlClient, k: 't1' | 't2') =>
      withTx(singleConnectionDb(sql), async (tx) => {
        attempts[k]++;
        const state = await loadThrottle(tx, key);
        if (attempts[k] === 1) await meet();
        await saveThrottle(tx, key, registerAttempt(state, now(), false));
      });
    const [r1, r2] = await Promise.allSettled([run(A, 't1'), run(B, 't2')]);
    const n = await failuresOf(key);
    const detail = `T1 ${settledText(r1)} em ${attempts.t1} tentativa(s); T2 ${settledText(r2)} em ${attempts.t2} tentativa(s); falhas gravadas: ${n}`;
    assert(r1.status === 'fulfilled' && r2.status === 'fulfilled' && attempts.t1 + attempts.t2 === 3 && n === 2, detail);
    return detail;
  });

  await check('(d) Handler real: dois POST /api/auth/login simultâneos com senha errada no mesmo e-mail', async () => {
    const begins = pool.stats.begins;
    const conflicts = pool.stats.conflicts;
    const [r1, r2] = await Promise.all([
      api('POST', '/api/auth/login', { body: { email: g1.email, password: 'senha-errada-123' } }),
      api('POST', '/api/auth/login', { body: { email: g1.email, password: 'senha-errada-123' } }),
    ]);
    const n = await failuresOf(emailKey(g1.email));
    const detail = `respostas ${r1.status} e ${r2.status}; ${pool.stats.begins - begins} BEGINs e ${
      pool.stats.conflicts - conflicts
    } erro(s) 40001 no pool; falhas gravadas: ${n}`;
    assert(r1.status === 401 && r2.status === 401 && n === 2, `${detail} ${r1.errorLog} ${r2.errorLog}`);
    return detail;
  });

  // Outros FOR UPDATE e FOR KEY SHARE de que o código depende -------------------------------------
  await check('lockWorkflow (FOR UPDATE) em duas criações de etapa no mesmo workflow: a segunda recebe 40001', async () => {
    const addStage = (name: string) => async (tx: SqlClient) => {
      assert((await lockWorkflow(tx, { orgId, workflowId: wf.id })) !== null, 'workflow não encontrado');
      const stages = await listStages(tx, { orgId, workflowId: wf.id });
      const position = stages.reduce((max, s) => Math.max(max, s.position), -1) + 1;
      await insertStage(tx, { orgId, workflowId: wf.id, name, nameKey: nameKey(name), color: 'slate', expectedDays: null, kind: 'open', position, now: new Date() });
    };
    const r = await race(conns, addStage('Nova A'), addStage('Nova B'), 'a');
    expectOk(r.a, 'T1');
    const conflict = expectConflict(r.b, 'T2');
    const stages = await withTx(db, (tx) => listStages(tx, { orgId, workflowId: wf.id }));
    const positions = stages.map((s) => s.position);
    assert(stages.some((s) => s.name === 'Nova A') && !stages.some((s) => s.name === 'Nova B') && new Set(positions).size === positions.length, json(stages));
    return `T1 confirmou; ${conflict}; nenhuma posição repetida`;
  });

  await check('readWorkflowForVisitorWrite (FOR KEY SHARE) + cadastro × arquivar (muda unique_slot): o cadastro recebe 40001', async () => {
    const only = must(wfArchive.stages[0], 'etapa');
    const r = await race(
      conns,
      async (tx) => {
        const w = await readWorkflowForVisitorWrite(tx, { orgId, workflowId: wfArchive.id });
        assert(w !== null && w.archivedAt === null, 'workflow arquivado no snapshot');
        await insertVisitor(tx, {
          orgId,
          workflowId: wfArchive.id,
          stageId: only.id,
          createdBy: g1.id,
          responsibleId: null,
          fullName: 'No arquivado',
          phone: null,
          email: null,
          address: null,
          firstVisitDate: FIRST_VISIT,
          origin: null,
          notes: null,
          now: new Date(),
        });
      },
      async (tx) => {
        await archiveWorkflow(tx, { orgId, workflowId: wfArchive.id }, new Date());
      },
      'b',
    );
    expectOk(r.b, 'T2 (arquiva)');
    const conflict = expectConflict(r.a, 'T1 (cadastra)');
    const inArchived = await countWhere('visitors', 'workflow_id = $1', [wfArchive.id]);
    assert(inArchived === 0, `${inArchived} visitantes no workflow arquivado`);
    return `T2 confirmou; ${conflict}; nenhum visitante entrou no workflow arquivado`;
  });

  const moveStep = (visitorId: string, to: StageRecord) => async (tx: SqlClient) => {
    const dest = await findStageForKeyShare(tx, { orgId, workflowId: wf.id, stageId: to.id });
    assert(dest !== null, 'destino não existe no snapshot');
    const from = must(await findStage(tx, { orgId, workflowId: wf.id, stageId: s0.id }), 'origem');
    const moved = await moveVisitorToStage(tx, {
      orgId,
      visitorId,
      from,
      to: dest,
      status: movementStatus(from, dest),
      actorId: g1.id,
      actorName: g1.name,
      now: new Date(),
    });
    assert(moved, 'o visitante não estava na origem');
  };
  const deleteEmptyStageStep = (stage: StageRecord) => async (tx: SqlClient) => {
    const target = { orgId, workflowId: wf.id, stageId: stage.id };
    assert((await countStageVisitors(tx, target)) === 0, 'etapa com visitantes no snapshot');
    assert(await deleteStageRow(tx, target), 'etapa não foi apagada');
  };

  await check('findStageForKeyShare (destino do move) × DELETE da etapa; a exclusão confirma primeiro: o move recebe 40001', async () => {
    const r = await race(conns, moveStep(v3, empty1), deleteEmptyStageStep(empty1), 'b');
    expectOk(r.b, 'T2 (exclui a etapa)');
    const conflict = expectConflict(r.a, 'T1 (move)');
    const where = await q<{ stage_id: string }>('SELECT stage_id FROM visitors WHERE id = $1', [v3]);
    assert(where[0]?.stage_id === s0.id, `visitante em ${where[0]?.stage_id}`);
    return `T2 confirmou; ${conflict}; o visitante ficou na origem`;
  });

  await check('findStageForKeyShare × DELETE da etapa; o move confirma primeiro: a exclusão recebe 40001 (FK sem CASCADE)', async () => {
    const r = await race(conns, moveStep(v3, empty2), deleteEmptyStageStep(empty2), 'a');
    expectOk(r.a, 'T1 (move)');
    const conflict = expectConflict(r.b, 'T2 (exclui a etapa)');
    const where = await q<{ stage_id: string }>('SELECT stage_id FROM visitors WHERE id = $1', [v3]);
    assert(where[0]?.stage_id === empty2.id && (await countWhere('stages', 'id = $1', [empty2.id])) === 1, `visitante em ${where[0]?.stage_id}`);
    return `T1 confirmou; ${conflict}; a etapa continua, com o visitante`;
  });

  const noteStep = (visitorId: string) => async (tx: SqlClient) => {
    const v = await findVisitorRecord(tx, { orgId, visitorId }, { forKeyShare: true });
    assert(v !== null, 'visitante não existe no snapshot');
    await insertNote(tx, { orgId, visitorId, authorId: g1.id, authorName: g1.name, body: 'Nota concorrente', isContact: false, channel: null, now: new Date() });
  };
  const deleteVisitorStep = (visitorId: string) => async (tx: SqlClient) => {
    const target = { orgId, visitorId };
    for (const table of VISITOR_CHILD_TABLES) await deleteVisitorChildren(tx, { ...target, table, limit: 100 });
    assert(!(await hasVisitorChildren(tx, target)), 'sobrou filho no snapshot');
    assert(await deleteVisitorRow(tx, target), 'visitante não foi apagado');
  };

  await check('findVisitorRecord FOR KEY SHARE + nota × exclusão do visitante; a exclusão confirma primeiro: a nota recebe 40001', async () => {
    const r = await race(conns, noteStep(v4), deleteVisitorStep(v4), 'b');
    expectOk(r.b, 'T2 (exclui o visitante)');
    const conflict = expectConflict(r.a, 'T1 (grava a nota)');
    const orphans = await countWhere('notes', 'visitor_id = $1', [v4]);
    assert(orphans === 0, `${orphans} notas órfãs`);
    return `T2 confirmou; ${conflict}; nenhuma nota órfã`;
  });

  await check('findVisitorRecord FOR KEY SHARE + nota × exclusão do visitante; a nota confirma primeiro: a exclusão recebe 40001', async () => {
    const r = await race(conns, noteStep(v5), deleteVisitorStep(v5), 'a');
    expectOk(r.a, 'T1 (grava a nota)');
    const conflict = expectConflict(r.b, 'T2 (exclui o visitante)');
    const notes = await countWhere('notes', 'visitor_id = $1', [v5]);
    const visitor = await countWhere('visitors', 'id = $1', [v5]);
    assert(notes === 1 && visitor === 1, `notas ${notes}, visitante ${visitor}`);
    return `T1 confirmou; ${conflict}; o visitante continua, com a nota`;
  });
}

// ---------------------------------------------------------------------------
// 4. Fluxos pelo handler
// ---------------------------------------------------------------------------

type ApiResponse<T> = { status: number; json: T; cookies: string[]; errorLog: string };

/** Chama o handler com um evento do API Gateway como o CloudFront mandaria (segredo de origem, Origin, JSON). */
async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  options: { body?: unknown; session?: string } = {},
): Promise<ApiResponse<T>> {
  const upper = method.toUpperCase();
  const queryAt = path.indexOf('?');
  const rawPath = queryAt === -1 ? path : path.slice(0, queryAt);
  const rawQueryString = queryAt === -1 ? '' : path.slice(queryAt + 1);
  const headers: Record<string, string> = { [ORIGIN_VERIFY_HEADER]: secrets.originVerify, 'user-agent': 'validate-api-sql' };
  if (isStateChangingMethod(upper)) headers['origin'] = allowedOriginFromEnv();
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  if (body !== undefined) headers['content-type'] = 'application/json';
  const event: HttpEvent = {
    version: '2.0',
    routeKey: '$default',
    rawPath,
    rawQueryString,
    headers,
    requestContext: { http: { method: upper, path: rawPath }, requestId: randomUUID() },
    isBase64Encoded: false,
    ...(body === undefined ? {} : { body }),
    ...(options.session === undefined ? {} : { cookies: [`${SESSION_COOKIE}=${options.session}`] }),
  };
  const from = logs.length;
  const result = await must(apiHandler, 'handler')(event);
  const errorLog = logs
    .slice(from)
    .filter((e) => e.level === 'error')
    .map((e) => json(e['error'] ?? e.msg))
    .join('; ');
  return {
    status: result.statusCode,
    json: (result.body === '' ? undefined : JSON.parse(result.body)) as T,
    cookies: result.cookies ?? [],
    errorLog,
  };
}

function expectStatus<T>(res: ApiResponse<T>, status: number, what: string): T {
  if (res.status !== status) {
    throw new Error(`${what}: esperava ${status}, recebeu ${res.status} ${json(res.json)}${res.errorLog ? ` (log: ${res.errorLog})` : ''}`);
  }
  return res.json;
}

function cookieToken(setCookie: string): string {
  const pair = setCookie.split(';', 1)[0] ?? '';
  if (!pair.startsWith(`${SESSION_COOKIE}=`)) throw new Error('cookie de sessão ausente');
  return pair.slice(SESSION_COOKIE.length + 1);
}

function sessionToken(res: { cookies: readonly string[] }): string {
  const cookie = res.cookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`) && !c.startsWith(`${SESSION_COOKIE}=;`));
  return cookieToken(must(cookie, 'Set-Cookie da sessão'));
}

function mailToken(to: string, path: '/convite' | '/redefinir-senha'): string {
  for (let i = mailbox.length - 1; i >= 0; i--) {
    const message = mailbox[i];
    if (message?.to !== to) continue;
    const match = new RegExp(`${path}#t=([A-Za-z0-9_-]+)`).exec(message.text);
    if (match?.[1]) return match[1];
  }
  throw new Error(`nenhum e-mail com ${path} para ${to}`);
}

/** Rotas de router.ts, com as exclusões em lotes de `SMALL_BATCH` linhas. */
function validationRoutes(): Route[] {
  const small: Record<string, RouteHandler> = {
    'DELETE /api/workflows/:id/stages/:stageId': createDeleteStageRoute({ batchSize: SMALL_BATCH }),
    'DELETE /api/tags/:id': createDeleteTagRoute({ batchSize: SMALL_BATCH }),
    'DELETE /api/visitors/:id': createDeleteVisitorRoute({ batchSize: SMALL_BATCH }),
    'DELETE /api/workflows/:id': createDeleteWorkflowRoute({ batchSize: SMALL_BATCH }),
  };
  let replaced = 0;
  const routes = ROUTES.map((route) => {
    const handler = small[`${route.method} ${route.path}`];
    if (handler === undefined) return route;
    replaced++;
    return { ...route, handler };
  });
  if (replaced !== Object.keys(small).length) throw new Error('rotas de exclusão não encontradas em ROUTES');
  return routes;
}

type FlowUser = 'gestora' | 'acolhedora' | 'removivel' | 'gestor2';
type SessionUser = Person & { session: string };

async function runFlows(pool: AdminPool, orgIds: string[]): Promise<void> {
  section(`Fluxos de ponta a ponta pelo handler real (exclusões com lote de ${SMALL_BATCH} linhas por transação)`);
  const db = pool.db;
  let broken = false;
  const step = async (name: string, fn: () => Promise<string>): Promise<void> => {
    if (broken) {
      report(name, 'skip', 'não rodou: um passo anterior do fluxo falhou');
      return;
    }
    if (!(await check(name, fn))) broken = true;
  };
  const S: {
    orgId?: string;
    inviteToken?: string;
    users: Partial<Record<FlowUser, SessionUser>>;
    workflow?: WorkflowJson;
    tags?: { jovens: string; casais: string };
    visitors: string[];
    acolhedoraVisitor?: string;
    removivelNote?: string;
  } = { users: {}, visitors: [] };
  const user = (k: FlowUser) => must(S.users[k], `usuário ${k}`);
  const orgId = () => must(S.orgId, 'organização');
  const wf = () => must(S.workflow, 'workflow');
  const stage = (i: number) => must(wf().stages[i], `etapa ${i}`);
  const tags = () => must(S.tags, 'tags');
  type Detail = { visitor: VisitorJson; notes: NoteJson[]; events: EventJson[] };
  const detail = async (visitorId: string, session: string) =>
    expectStatus(await api<Detail>('GET', `/api/visitors/${visitorId}`, { session }), 200, 'GET /api/visitors/:id');

  await step('create-org (CLI 8.7): createOrganization grava Organização, Gestor convidado e convite numa transação', async () => {
    let token: string | undefined;
    const email = `gestora-${runId}${EMAIL_SUFFIX}`;
    const result = await createOrganization(
      db,
      { name: `${ORG_MARK}${runId} Fluxo`, gestorName: 'Gestora Validação', gestorEmail: email },
      {
        now: Date.now(),
        sendInvite: async (input) => {
          token = input.token;
        },
      },
    );
    orgIds.push(result.organization.id);
    S.orgId = result.organization.id;
    assert(result.delivery.sent && token !== undefined, 'convite não emitido');
    S.inviteToken = token;
    const rows = await q<{ status: string; tokens: number }>(
      `SELECT u.status, (SELECT count(*)::int FROM auth_tokens t WHERE t.user_id = u.id AND t.kind = 'invite') AS tokens
         FROM users u WHERE u.id = $1`,
      [result.gestor.id],
    );
    assert(rows[0]?.status === 'invited' && rows[0].tokens === 1, json(rows));
    return 'Organização e Gestor (invited, sem senha) gravados, 1 convite com hash no banco';
  });

  await step('POST /api/auth/accept-invite: senha gravada, conta ativa e sessão aberta; o link não vale de novo', async () => {
    const token = must(S.inviteToken, 'token');
    const res = await api<MeBody>('POST', '/api/auth/accept-invite', { body: { token, password: PASSWORD } });
    const me = expectStatus(res, 200, 'accept-invite');
    assert(me.user.role === 'gestor' && me.organization.id === orgId(), json(me));
    S.users.gestora = { id: me.user.id, name: me.user.name, email: me.user.email, session: sessionToken(res) };
    expectStatus(await api('POST', '/api/auth/accept-invite', { body: { token, password: PASSWORD } }), 410, 'convite repetido');
    return 'conta active e cookie __Host-vs; o mesmo link responde 410';
  });

  await step('POST /api/auth/login: falhas em login_throttle (FOR UPDATE + upsert jsonb), zeradas no sucesso; GET /api/me', async () => {
    const g = user('gestora');
    const key = emailKey(g.email);
    for (let i = 1; i <= 2; i++) {
      expectStatus(await api('POST', '/api/auth/login', { body: { email: g.email.toUpperCase(), password: 'senha-errada-123' } }), 401, `falha ${i}`);
    }
    const failures = (await q<{ n: number }>('SELECT jsonb_array_length(failures) AS n FROM login_throttle WHERE email_key = $1', [key]))[0]?.n;
    assert(failures === 2, `${failures} falhas gravadas`);
    const ok = await api<MeBody>('POST', '/api/auth/login', { body: { email: g.email, password: PASSWORD } });
    expectStatus(ok, 200, 'login');
    const rows = await countWhere('login_throttle', 'email_key = $1', [key]);
    assert(rows === 0, `${rows} linhas depois do sucesso`);
    g.session = sessionToken(ok);
    const me = expectStatus(await api<MeBody>('GET', '/api/me', { session: g.session }), 200, 'GET /api/me');
    assert(me.user.id === g.id, json(me));
    return '2 falhas gravadas (o e-mail em maiúsculas cai na mesma chave); o sucesso apagou a linha; /api/me 200';
  });

  await step('POST /api/users (usuário e convite na mesma transação) e aceite dos convites; e-mail repetido → 409', async () => {
    const g = user('gestora');
    const specs: readonly [FlowUser, string, Role][] = [
      ['acolhedora', 'Acolhedora Validação', 'acolhedor'],
      ['removivel', 'Removível Validação', 'acolhedor'],
      ['gestor2', 'Gestor Dois Validação', 'gestor'],
    ];
    for (const [key, name, role] of specs) {
      const email = `${key}-${runId}${EMAIL_SUFFIX}`;
      const created = expectStatus(
        await api<{ user: UserBody }>('POST', '/api/users', { session: g.session, body: { name, email, role } }),
        201,
        `POST /api/users ${key}`,
      ).user;
      assert(created.status === 'invited' && created.role === role, json(created));
      const accepted = await api<MeBody>('POST', '/api/auth/accept-invite', { body: { token: mailToken(email, '/convite'), password: PASSWORD } });
      expectStatus(accepted, 200, `accept-invite ${key}`);
      S.users[key] = { id: created.id, name, email, session: sessionToken(accepted) };
    }
    const dup = await api('POST', '/api/users', {
      session: g.session,
      body: { name: 'Repetida', email: user('acolhedora').email.toUpperCase(), role: 'acolhedor' },
    });
    expectStatus(dup, 409, 'e-mail repetido');
    return '3 usuários criados como invited e ativados pelo convite; e-mail repetido com outras maiúsculas → 409';
  });

  await step('GET /api/users (LEFT JOIN sessions, max, GROUP BY) e /api/users/assignable; Acolhedor → 403', async () => {
    const g = user('gestora');
    const list = expectStatus(await api<{ users: UserBody[] }>('GET', '/api/users', { session: g.session }), 200, 'GET /api/users').users;
    assert(list.length === 4 && list.every((x) => x.status === 'active' && x.last_seen_at !== null), json(list));
    const assignable = expectStatus(
      await api<{ users: { id: string; name: string }[] }>('GET', '/api/users/assignable', { session: g.session }),
      200,
      'assignable',
    ).users;
    assert(assignable.length === 4, json(assignable));
    expectStatus(await api('GET', '/api/users', { session: user('acolhedora').session }), 403, 'Acolhedor em /api/users');
    return '4 usuários ativos com last_seen_at; 4 assinaláveis';
  });

  await step('POST /api/workflows com modelo inicial; POST, PATCH e PUT order de etapas (FOR UPDATE no workflow); nome repetido → 409', async () => {
    const session = user('gestora').session;
    const created = expectStatus(
      await api<{ workflow: WorkflowJson }>('POST', '/api/workflows', { session, body: { name: 'Acolhimento', useTemplate: true } }),
      201,
      'POST /api/workflows',
    ).workflow;
    assert(
      created.stages.length === WORKFLOW_TEMPLATE_STAGES.length && created.stages.every((s, i) => s.position === i),
      json(created.stages),
    );
    const id = created.id;
    const extra = expectStatus(
      await api<{ stage: StageJson }>('POST', `/api/workflows/${id}/stages`, { session, body: { name: 'Retorno', color: 'purple', expected_days: 10 } }),
      201,
      'POST stage',
    ).stage;
    assert(extra.position === WORKFLOW_TEMPLATE_STAGES.length, json(extra));
    const patched = expectStatus(
      await api<{ stage: StageJson }>('PATCH', `/api/workflows/${id}/stages/${extra.id}`, { session, body: { expected_days: 12 } }),
      200,
      'PATCH stage',
    ).stage;
    assert(patched.expected_days === 12, json(patched));
    const ids = [...created.stages.map((s) => s.id), extra.id];
    const reorder = async (order: string[]) =>
      expectStatus(await api<{ stages: StageJson[] }>('PUT', `/api/workflows/${id}/stages/order`, { session, body: { stage_ids: order } }), 200, 'PUT order')
        .stages;
    const reversed = await reorder([...ids].reverse());
    assert(reversed.map((s) => s.id).join() === [...ids].reverse().join() && reversed.every((s, i) => s.position === i), json(reversed));
    const restored = await reorder(ids);
    assert(restored.map((s) => s.id).join() === ids.join(), json(restored));
    expectStatus(await api('POST', '/api/workflows', { session, body: { name: '  ACOLHIMENTO ' } }), 409, 'nome repetido');
    S.workflow = { ...created, stages: restored };
    return `${created.stages.length} etapas do modelo + 1; ordem invertida e restaurada (posições 0..${ids.length - 1})`;
  });

  await step('POST, PATCH e GET /api/tags; nome repetido (name_key) → 409', async () => {
    const session = user('gestora').session;
    const create = async (name: string, color: string) =>
      expectStatus(await api<{ tag: Tag }>('POST', '/api/tags', { session, body: { name, color } }), 201, `POST tag ${name}`).tag;
    const jovens = await create('Jovens', 'blue');
    const casais = await create('Casais', 'red');
    expectStatus(await api('POST', '/api/tags', { session, body: { name: '  jovens ', color: 'green' } }), 409, 'tag repetida');
    const patched = expectStatus(await api<{ tag: Tag }>('PATCH', `/api/tags/${casais.id}`, { session, body: { color: 'pink' } }), 200, 'PATCH tag').tag;
    assert(patched.color === 'pink', json(patched));
    const list = expectStatus(await api<{ tags: Tag[] }>('GET', '/api/tags', { session: user('acolhedora').session }), 200, 'GET /api/tags').tags;
    assert(list.length === 2, json(list));
    S.tags = { jovens: jovens.id, casais: casais.id };
    return '2 tags; repetida → 409; cor trocada; o Acolhedor lê o catálogo';
  });

  await step('POST /api/workflows/:id/visitors (FOR KEY SHARE em workflow, Responsável e tags; evento created; Responsável forçado do Acolhedor)', async () => {
    const g = user('gestora');
    const removivel = user('removivel');
    const acolhedora = user('acolhedora');
    const first = stage(0);
    const today = todayInSaoPaulo(new Date());
    for (let i = 1; i <= 6; i++) {
      const v = expectStatus(
        await api<{ visitor: VisitorJson }>('POST', `/api/workflows/${wf().id}/visitors`, {
          session: g.session,
          body: { full_name: `Visitante ${i}`, phone: `(11) 98765-43${i}0`, responsible_id: removivel.id, tag_ids: [tags().jovens] },
        }),
        201,
        `POST visitante ${i}`,
      ).visitor;
      assert(
        v.stage.id === first.id && v.first_visit_date === today && v.phone === `119876543${i}0` && v.responsible_id === removivel.id && v.tags.length === 1,
        json(v),
      );
      S.visitors.push(v.id);
    }
    const own = expectStatus(
      await api<{ visitor: VisitorJson }>('POST', `/api/workflows/${wf().id}/visitors`, {
        session: acolhedora.session,
        body: { full_name: 'Visitante da Acolhedora', responsible_id: g.id, first_visit_date: FIRST_VISIT },
      }),
      201,
      'POST visitante da Acolhedora',
    ).visitor;
    assert(own.responsible_id === acolhedora.id && own.first_visit_date === FIRST_VISIT, json(own));
    S.acolhedoraVisitor = own.id;
    expectStatus(
      await api('POST', `/api/workflows/${wf().id}/visitors`, { session: g.session, body: { full_name: 'Tag inexistente', tag_ids: [randomUUID()] } }),
      422,
      'tag inexistente',
    );
    return `6 visitantes da Gestora (data padrão ${today}, telefone só com dígitos) e 1 da Acolhedora com ela como Responsável; tag inexistente → 422`;
  });

  await step('GET /api/workflows/:id/board com escopo por perfil', async () => {
    const board = async (k: FlowUser) =>
      expectStatus(await api<BoardJson>('GET', `/api/workflows/${wf().id}/board`, { session: user(k).session }), 200, `board ${k}`);
    const g = await board('gestora');
    const a = await board('acolhedora');
    const r = await board('removivel');
    assert(g.visitors.length === 7 && g.stages.length === WORKFLOW_TEMPLATE_STAGES.length + 1, `Gestora ${g.visitors.length}`);
    assert(a.visitors.length === 1 && a.visitors[0]?.id === S.acolhedoraVisitor, `Acolhedora ${a.visitors.length}`);
    assert(r.visitors.length === 6, `Removível ${r.visitors.length}`);
    return 'Gestora vê 7, Acolhedora 1 (o dela), Acolhedor removível 6';
  });

  await step('GET e PATCH /api/visitors/:id: tags, Responsável e e-mail; eventos edited e responsible_changed', async () => {
    const g = user('gestora');
    const v1 = must(S.visitors[0], 'v1');
    const before = await detail(v1, g.session);
    assert(before.events.length === 1 && before.events[0]?.type === 'created' && before.visitor.first_visit_date !== '', json(before.events));
    const patched = expectStatus(
      await api<{ visitor: VisitorJson }>('PATCH', `/api/visitors/${v1}`, {
        session: g.session,
        body: { tag_ids: [tags().jovens, tags().casais], responsible_id: user('acolhedora').id, email: `visitante-${runId}${EMAIL_SUFFIX}` },
      }),
      200,
      'PATCH visitante',
    ).visitor;
    assert(patched.responsible_id === user('acolhedora').id && patched.tags.length === 2, json(patched));
    const after = await detail(v1, g.session);
    const types = after.events.map((e) => e.type).sort().join(',');
    const change = after.events.find((e) => e.type === 'responsible_changed');
    assert(
      types === 'created,edited,responsible_changed' &&
        change?.from_responsible_name === user('removivel').name &&
        change.to_responsible_name === user('acolhedora').name,
      json(after.events),
    );
    expectStatus(await api('GET', `/api/visitors/${v1}`, { session: user('removivel').session }), 404, 'ex-Responsável lendo');
    return `eventos ${types}; troca "${change.from_responsible_name}" → "${change.to_responsible_name}"; o ex-Responsável recebe 404`;
  });

  await step('POST /api/visitors/:id/move (FOR KEY SHARE no destino; evento moved); mesma etapa não grava nada', async () => {
    const a = user('acolhedora');
    const v1 = must(S.visitors[0], 'v1');
    const before = await detail(v1, a.session);
    const moved = expectStatus(
      await api<{ visitor: VisitorJson }>('POST', `/api/visitors/${v1}/move`, { session: a.session, body: { stage_id: stage(1).id } }),
      200,
      'move',
    ).visitor;
    assert(moved.stage.id === stage(1).id, json(moved.stage));
    const after = await detail(v1, a.session);
    const e = after.events.find((x) => x.type === 'moved');
    assert(
      e !== undefined &&
        e.movement_status === 'avancou' &&
        e.from_stage_entered_at === before.visitor.stage_entered_at &&
        e.from_stage_name === stage(0).name &&
        e.to_stage_name === stage(1).name &&
        e.actor_name === a.name,
      json(e),
    );
    expectStatus(await api('POST', `/api/visitors/${v1}/move`, { session: a.session, body: { stage_id: stage(1).id } }), 200, 'move repetido');
    const again = await detail(v1, a.session);
    assert(again.events.length === after.events.length, `${again.events.length} eventos depois do move repetido`);
    return `evento moved (${e.from_stage_name} → ${e.to_stage_name}, avancou, from_stage_entered_at certo); repetido não gravou evento`;
  });

  await step('POST /api/visitors/:id/notes e PATCH /api/notes/:id (FOR KEY SHARE no visitante; evento note_edited); outro autor → 403', async () => {
    const a = user('acolhedora');
    const v1 = must(S.visitors[0], 'v1');
    const created = expectStatus(
      await api<{ note: NoteJson }>('POST', `/api/visitors/${v1}/notes`, { session: a.session, body: { body: 'Primeiro contato', is_contact: true, channel: 'whatsapp' } }),
      201,
      'POST nota',
    ).note;
    const edited = expectStatus(
      await api<{ note: NoteJson }>('PATCH', `/api/notes/${created.id}`, { session: a.session, body: { body: 'Primeiro contato (editado)' } }),
      200,
      'PATCH nota',
    ).note;
    assert(edited.edited_at !== null && edited.created_at === created.created_at && edited.channel === 'whatsapp', json(edited));
    expectStatus(await api('PATCH', `/api/notes/${created.id}`, { session: user('gestora').session, body: { body: 'x' } }), 403, 'Gestora editando nota alheia');
    const events = (await detail(v1, a.session)).events;
    assert(events.some((x) => x.type === 'note_edited'), json(events));
    const v2 = must(S.visitors[1], 'v2');
    S.removivelNote = expectStatus(
      await api<{ note: NoteJson }>('POST', `/api/visitors/${v2}/notes`, { session: user('removivel').session, body: { body: 'Nota do removível', is_contact: false } }),
      201,
      'nota do removível',
    ).note.id;
    return 'nota de contato criada e editada (created_at mantido, edited_at preenchido, evento note_edited)';
  });

  await step(`DELETE /api/workflows/:id/stages/:stageId: 409 sem destino; com ?move_to= em lotes de ${SMALL_BATCH} linhas`, async () => {
    const session = user('gestora').session;
    const first = stage(0);
    const second = stage(1);
    const occupied = await api<{ visitors: number }>('DELETE', `/api/workflows/${wf().id}/stages/${first.id}`, { session });
    const count = expectStatus(occupied, 409, 'sem destino').visitors;
    assert(count === 6, `${count} visitantes na etapa`);
    const begins = pool.stats.begins;
    const res = expectStatus(
      await api<{ moved: number; stages: StageJson[] }>('DELETE', `/api/workflows/${wf().id}/stages/${first.id}?move_to=${second.id}`, { session }),
      200,
      'com destino',
    );
    const txs = pool.stats.begins - begins;
    assert(
      res.moved === 6 && res.stages.length === WORKFLOW_TEMPLATE_STAGES.length && res.stages.every((s, i) => s.position === i) && !res.stages.some((s) => s.id === first.id),
      json(res),
    );
    const events = await countWhere(
      'visitor_events',
      "organization_id = $1 AND type = 'moved' AND from_stage_id = $2 AND to_stage_id = $3 AND from_stage_entered_at IS NOT NULL AND movement_status = 'avancou'",
      [orgId(), first.id, second.id],
    );
    assert(events === 7, `${events} eventos moved`);
    S.workflow = { ...wf(), stages: res.stages };
    return `6 movidos em ${txs} transações (1 de conferência, 7 de lote com 1 visitante cada, a última vazia, e a final); posições recompactadas 0..${
      res.stages.length - 1
    }; 7 eventos moved com from_stage_entered_at`;
  });

  await step(`DELETE /api/tags/:id em lotes (${SMALL_BATCH - 1} vínculos por transação)`, async () => {
    const jovens = tags().jovens;
    const before = await countWhere('visitor_tags', 'tag_id = $1', [jovens]);
    const begins = pool.stats.begins;
    expectStatus(await api('DELETE', `/api/tags/${jovens}`, { session: user('gestora').session }), 204, 'DELETE tag');
    const txs = pool.stats.begins - begins;
    const links = await countWhere('visitor_tags', 'tag_id = $1', [jovens]);
    const rows = await countWhere('tags', 'id = $1', [jovens]);
    assert(before === 6 && links === 0 && rows === 0, `antes ${before}, depois ${links} vínculos e ${rows} tag`);
    return `${before} vínculos apagados; ${txs} transações (1 de conferência + ${txs - 1} de lote, a última com a tag)`;
  });

  await step(`DELETE /api/visitors/:id em lotes (${SMALL_BATCH - 1} filhos por transação)`, async () => {
    const v1 = must(S.visitors[0], 'v1');
    const children = async () =>
      (await countWhere('visitor_tags', 'visitor_id = $1', [v1])) +
      (await countWhere('notes', 'visitor_id = $1', [v1])) +
      (await countWhere('visitor_events', 'visitor_id = $1', [v1]));
    const before = await children();
    const begins = pool.stats.begins;
    expectStatus(await api('DELETE', `/api/visitors/${v1}`, { session: user('gestora').session }), 204, 'DELETE visitante');
    const txs = pool.stats.begins - begins;
    const after = await children();
    const rows = await countWhere('visitors', 'id = $1', [v1]);
    assert(before === 7 && after === 0 && rows === 0, `filhos antes ${before}, depois ${after}; visitante ${rows}`);
    expectStatus(await api('GET', `/api/visitors/${v1}`, { session: user('gestora').session }), 404, 'GET depois da exclusão');
    return `${before} filhos (1 tag, 1 nota, 5 eventos) e o visitante apagados; ${txs} transações (1 de conferência + ${txs - 1} de lote)`;
  });

  await step('DELETE /api/users/:id: lotes de Responsável, sessões e tokens; nome do autor preservado', async () => {
    const r = user('removivel');
    const responsible = await countWhere('visitors', 'responsible_id = $1', [r.id]);
    const begins = pool.stats.begins;
    expectStatus(await api('DELETE', `/api/users/${r.id}`, { session: user('gestora').session }), 204, 'DELETE usuário');
    const txs = pool.stats.begins - begins;
    const left = {
      users: await countWhere('users', 'id = $1', [r.id]),
      sessions: await countWhere('sessions', 'user_id = $1', [r.id]),
      tokens: await countWhere('auth_tokens', 'user_id = $1', [r.id]),
      responsible: await countWhere('visitors', 'responsible_id = $1', [r.id]),
    };
    const note = (await q<{ author_id: string | null; author_name: string }>('SELECT author_id, author_name FROM notes WHERE id = $1', [
      must(S.removivelNote, 'nota'),
    ]))[0];
    assert(
      responsible === 5 && Object.values(left).every((n) => n === 0) && note?.author_id === r.id && note.author_name === r.name,
      `Responsável antes ${responsible}; sobras ${json(left)}; nota ${json(note)}`,
    );
    expectStatus(await api('GET', '/api/me', { session: r.session }), 401, 'sessão do removido');
    return `${responsible} visitantes sem Responsável, sessão e convite apagados, linha do usuário apagada em ${txs} transações; a nota mantém author_name`;
  });

  await step('PATCH /api/users/:id: desativar revoga as sessões; último Gestor ativo protegido (409); reativar', async () => {
    const g = user('gestora');
    const g2 = user('gestor2');
    const off = expectStatus(
      await api<{ user: UserBody }>('PATCH', `/api/users/${g2.id}`, { session: g.session, body: { status: 'deactivated' } }),
      200,
      'desativar',
    ).user;
    assert(off.status === 'deactivated', json(off));
    const open = await countWhere('sessions', 'user_id = $1 AND revoked_at IS NULL', [g2.id]);
    assert(open === 0, `${open} sessões abertas`);
    expectStatus(await api('GET', '/api/me', { session: g2.session }), 401, 'sessão do desativado');
    const last = await api<{ error: string }>('PATCH', `/api/users/${g.id}`, { session: g.session, body: { role: 'acolhedor' } });
    assert(expectStatus(last, 409, 'último Gestor').error === ERROR_MESSAGES.gestorRequired, json(last.json));
    const on = expectStatus(
      await api<{ user: UserBody }>('PATCH', `/api/users/${g2.id}`, { session: g.session, body: { status: 'active' } }),
      200,
      'reativar',
    ).user;
    assert(on.status === 'active', json(on));
    return 'desativado com sessões revogadas (401); rebaixar a única Gestora ativa → 409; reativado como active';
  });

  await step(`DELETE /api/workflows/:id sem visitantes publicados: exclusão das sobras de importação em lotes de ${SMALL_BATCH}`, async () => {
    const g = user('gestora');
    const temp = expectStatus(
      await api<{ workflow: WorkflowJson }>('POST', '/api/workflows', { session: g.session, body: { name: 'Temporário' } }),
      201,
      'POST workflow',
    ).workflow;
    const only = expectStatus(
      await api<{ stage: StageJson }>('POST', `/api/workflows/${temp.id}/stages`, { session: g.session, body: { name: 'Única' } }),
      201,
      'POST stage',
    ).stage;
    const importId = must(
      (
        await q<{ id: string }>(
          `INSERT INTO imports (organization_id, workflow_id, stage_id, created_by, status, total_rows, created_at)
           VALUES ($1, $2, $3, $4, 'running', 3, now() - interval '20 minutes') RETURNING id`,
          [orgId(), temp.id, only.id, g.id],
        )
      )[0]?.id,
      'import',
    );
    const ids = (
      await q<{ id: string }>(
        `INSERT INTO visitors (organization_id, workflow_id, stage_id, full_name, first_visit_date, visible, import_id)
         SELECT $1::uuid, $2::uuid, $3::uuid, n, $4::date, false, $5::uuid FROM unnest($6::text[]) AS n RETURNING id`,
        [orgId(), temp.id, only.id, FIRST_VISIT, importId, ['Importado 1', 'Importado 2', 'Importado 3']],
      )
    ).map((r) => r.id);
    await q(
      `INSERT INTO visitor_events (organization_id, visitor_id, type, origin, actor_id, actor_name)
       SELECT $1::uuid, v, 'created', 'importacao', $2::uuid, $3::text FROM unnest($4::uuid[]) AS v`,
      [orgId(), g.id, g.name, ids],
    );
    await q(
      `INSERT INTO notes (organization_id, visitor_id, author_id, author_name, body)
       SELECT $1::uuid, v, $2::uuid, $3::text, 'Nota importada' FROM unnest($4::uuid[]) AS v`,
      [orgId(), g.id, g.name, ids],
    );
    await q('INSERT INTO visitor_tags (visitor_id, tag_id, organization_id) SELECT v, $1::uuid, $2::uuid FROM unnest($3::uuid[]) AS v', [
      tags().casais,
      orgId(),
      ids,
    ]);
    const begins = pool.stats.begins;
    const res = expectStatus(await api<{ outcome: string }>('DELETE', `/api/workflows/${temp.id}`, { session: g.session }), 200, 'DELETE workflow');
    const txs = pool.stats.begins - begins;
    const left = {
      workflows: await countWhere('workflows', 'id = $1', [temp.id]),
      stages: await countWhere('stages', 'workflow_id = $1', [temp.id]),
      visitors: await countWhere('visitors', 'workflow_id = $1', [temp.id]),
      imports: await countWhere('imports', 'workflow_id = $1', [temp.id]),
      children:
        (await countWhere('visitor_tags', 'visitor_id = ANY($1::uuid[])', [ids])) +
        (await countWhere('notes', 'visitor_id = ANY($1::uuid[])', [ids])) +
        (await countWhere('visitor_events', 'visitor_id = ANY($1::uuid[])', [ids])),
    };
    assert(res.outcome === 'deleted' && Object.values(left).every((n) => n === 0), `${json(res)}; sobras ${json(left)}`);
    return `outcome deleted; 3 visitantes ocultos com 9 filhos, 1 importação, a etapa e o workflow apagados em ${txs} transações`;
  });

  await step('DELETE /api/workflows/:id com visitantes publicados: só arquiva; cadastro nele → 422', async () => {
    const g = user('gestora');
    const res = expectStatus(
      await api<{ outcome: string; workflow?: WorkflowJson }>('DELETE', `/api/workflows/${wf().id}`, { session: g.session }),
      200,
      'DELETE workflow',
    );
    assert(res.outcome === 'archived' && res.workflow?.archived_at != null, json(res));
    const refused = await api<{ error: string }>('POST', `/api/workflows/${wf().id}/visitors`, { session: g.session, body: { full_name: 'Depois do arquivamento' } });
    assert(expectStatus(refused, 422, 'cadastro no arquivado').error === ERROR_MESSAGES.workflowArchived, json(refused.json));
    const list = expectStatus(await api<{ workflows: WorkflowJson[] }>('GET', '/api/workflows', { session: g.session }), 200, 'GET /api/workflows').workflows;
    assert(list.length === 1 && list[0]?.archived_at != null, json(list));
    return 'outcome archived; "Este workflow está arquivado" no cadastro; a lista mostra o arquivado';
  });

  await step('POST /api/auth/forgot e /api/auth/reset: link de uso único, sessões revogadas, login com a senha nova', async () => {
    const a = user('acolhedora');
    expectStatus(await api('POST', '/api/auth/forgot', { body: { email: a.email } }), 202, 'forgot');
    const token = mailToken(a.email, '/redefinir-senha');
    expectStatus(await api('POST', '/api/auth/reset', { body: { token, password: NEW_PASSWORD } }), 204, 'reset');
    expectStatus(await api('POST', '/api/auth/reset', { body: { token, password: NEW_PASSWORD } }), 410, 'reset repetido');
    expectStatus(await api('GET', '/api/me', { session: a.session }), 401, 'sessão antiga');
    const login = await api<MeBody>('POST', '/api/auth/login', { body: { email: a.email, password: NEW_PASSWORD } });
    expectStatus(login, 200, 'login com a senha nova');
    a.session = sessionToken(login);
    return 'reset 204 e depois 410; a sessão antiga responde 401; a senha nova entra';
  });

  await step('POST /api/auth/logout: sessão revogada', async () => {
    const g = user('gestora');
    expectStatus(await api('POST', '/api/auth/logout', { session: g.session }), 204, 'logout');
    expectStatus(await api('GET', '/api/me', { session: g.session }), 401, 'depois do logout');
    return '204 e depois 401';
  });
}

// ---------------------------------------------------------------------------
// Execução
// ---------------------------------------------------------------------------

function finish(): void {
  const by = (s: Status) => results.filter((r) => r.status === s).length;
  console.log(`\n${by('ok')} OK, ${by('fail')} FALHA, ${by('info')} INFO, ${by('skip')} PULO (de ${results.length} itens)`);
  if (by('fail') > 0 || by('skip') > 0) process.exitCode = 1;
}

async function main(): Promise<void> {
  const target = dsqlTargetFromEnv();
  runId = randomBytes(4).toString('hex');
  console.log(`Validando o SQL da API em ${target.endpoint} (execução ${runId}, rascunho ${ORG_MARK}${runId} e *${EMAIL_SUFFIX})`);

  section('Trava de segurança (só leitura)');
  let gate: { total: Counts; scratch: Counts };
  try {
    gate = await safetyGate(target);
  } catch (error) {
    report('Contagem inicial', 'fail', describeError(error));
    finish();
    return;
  }
  const foreign = DOMAIN_TABLES.filter((t) => gate.total[t] - gate.scratch[t] > 0);
  report(
    'Contagem inicial das tabelas de domínio',
    foreign.length === 0 ? 'ok' : 'fail',
    DOMAIN_TABLES.map((t) => `${t} ${gate.total[t]}${gate.scratch[t] > 0 ? ` (${gate.scratch[t]} de rascunho)` : ''}`).join(', '),
  );
  if (foreign.length > 0) {
    report('Validação', 'fail', `há linhas que não são rascunho desta validação em ${foreign.join(', ')}; nada foi gravado`);
    finish();
    return;
  }

  secrets = { originVerify: randomBytes(24).toString('base64url'), sessionPepper: randomBytes(24).toString('base64url') };
  setSecrets(secrets);
  setMailer(async (message) => {
    mailbox.push(message);
  });
  const pool = adminPool(target);
  verifyDb = pool.db;
  setDb(pool.db);
  apiHandler = createHandler({ routes: validationRoutes(), logSink: (entry) => logs.push(entry) });

  const orgIds: string[] = [];
  let a: pg.Client | undefined;
  let b: pg.Client | undefined;
  try {
    if (DOMAIN_TABLES.some((t) => gate.scratch[t] > 0)) {
      await cleanupWithRetries(target, [], 'Limpeza inicial (sobras de uma execução interrompida)');
    }
    a = await connectAdmin(target, 'visitantes-validate-api-a');
    b = await connectAdmin(target, 'visitantes-validate-api-b');
    await runConstructs(pool.db, orgIds);
    await runConcurrency(pool, sqlOf(a), sqlOf(b), orgIds);
    await runFlows(pool, orgIds);
  } catch (error) {
    report('Execução', 'fail', describeError(error));
  } finally {
    setDb(undefined);
    setSecrets(null);
    setMailer(null);
    await a?.end().catch(() => {});
    await b?.end().catch(() => {});
    await pool.end().catch(() => {});
    section('Limpeza');
    await cleanupWithRetries(target, orgIds, 'Limpeza final');
  }
  finish();
}

main().catch((error: unknown) => {
  console.error(describeError(error));
  process.exitCode = 1;
});
