// SQL dos relatórios (tarefa 14.8; design, "Relatórios (`computeReport`)"; Req. 13.2, 13.3, 13.6).
//
// `loadReportData` monta o `ReportData` que `computeReport` (shared/reports/compute.ts) recebe, numa
// transação só (snapshot único), com seis consultas no máximo e nenhuma por visitante. Toda consulta
// filtra `organization_id` (Req. 2.3), e só entram visitantes com `visible = true` (Req. 12.14).
//
// O SQL corta só o que `computeReport` descartaria de qualquer jeito, então o resultado é o mesmo
// de passar a organização inteira (o teste de equivalência de routes/reports.test.ts confere):
// - Workflow e Tags: `computeReport` restringe V, contatos e movimentações aos visitantes que passam
//   nos dois filtros. O SQL aplica os filtros (e `visible = true`) na consulta de visitantes; os
//   contatos e movimentações de visitantes que não vieram saem em memória, no fim.
// - Período: contatos e movimentações só contam com data no Período (leitura 1 de compute.ts),
//   inclusive nas taxas e no tempo por etapa. O SQL usa as mesmas bordas `[start, end)` de
//   `periodBounds`.
// - Contatos e movimentações são lidos sem junção com `visitors`, só pelos índices
//   `(organization_id, is_contact, created_at)` e `(organization_id, type, created_at)`. Com a
//   junção, o PGlite sem estatísticas escolheu um nested loop pelo índice de organização de
//   `visitors` e levou 13 s com 5.000 visitantes e 30.000 registros no ano; sem ela, o plano não
//   depende de estatísticas.
// - Pessoa (o Acolhedor, ou o Responsável escolhido pelo Gestor): contatos e movimentações só dela
//   (`author_id`, `actor_id`). Os visitantes são os dela como Responsável mais os que têm registro
//   dela no Período, que `computeReport` precisa para aplicar Workflow e Tags a esses registros
//   (leitura 2). Esses visitantes extras só entram nas contas dos registros da própria pessoa.
// - Movimentações: só eventos `moved` com `movement_status` preenchido (`ReportMovement` exige o
//   status, que agrupa a contagem por status, Req. 13.9). As rotas sempre gravam o status.
// - Etapas: todas as da organização, inclusive de workflows arquivados. São poucas, e sem Workflow
//   escolhido "Visitantes por etapa" lista as de todos os workflows (leitura 8).
// - Tags dos visitantes: todas as tags de cada visitante carregado.
// - Usuários (`includeUsers`, só para o Gestor): todos os da organização, em qualquer situação
//   (`active`, `invited` ou `deactivated`). Desativado continua com os visitantes e o histórico
//   (Req. 4.4), e convidado pode ser Responsável (os usuários migrados entram `invited`, Req. 14.3);
//   fora da lista, eles apareceriam na tabela sem nome. Usuário removido não está em `users`: os
//   registros dele aparecem na linha sem nome (leitura 9). Para o Acolhedor a tabela por
//   Responsável não existe (`byResponsible: null`) e a lista fica vazia.
import type {
  ReportContact,
  ReportData,
  ReportMovement,
  ReportStage,
  ReportUser,
  ReportVisitor,
} from '@visitantes/shared/reports/compute';
import type { MovementStatus, StageKind } from '@visitantes/shared/types';
import type { SqlClient } from '../db/client.ts';
import { toEpochMs } from './convert.ts';

export type ReportScope = {
  orgId: string;
  /** Um workflow, ou `null` para todos. */
  workflowId: string | null;
  /** Visitantes com pelo menos uma destas tags; lista vazia não filtra. */
  tagIds: readonly string[];
  /** O Acolhedor, ou o Responsável do filtro do Gestor; `null` para a organização inteira. */
  personId: string | null;
  /** Período em epoch ms, `[start, end)`, de `periodBounds`. */
  start: number;
  end: number;
  /** Carrega `users` (só o relatório do Gestor tem a tabela por Responsável). */
  includeUsers: boolean;
};

/** Parâmetros numerados de uma consulta. */
class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

function toDate(value: unknown, what: string): Date {
  const ms = toEpochMs(value);
  if (ms === null) throw new Error(`reports: ${what} inválido no banco`);
  return new Date(ms);
}

function toOptionalDate(value: unknown, what: string): Date | null {
  return value == null ? null : toDate(value, what);
}

/**
 * Visitantes (alias `v`) publicados da organização que passam em Workflow e Tags. `org` é o
 * parâmetro já criado com o id da organização.
 */
function visitorFilter(p: Params, scope: ReportScope, org: string): string {
  const parts = [`v.organization_id = ${org}`, 'v.visible = true'];
  if (scope.workflowId !== null) parts.push(`v.workflow_id = ${p.add(scope.workflowId)}`);
  if (scope.tagIds.length > 0) {
    parts.push(
      `EXISTS (SELECT 1 FROM visitor_tags ft
                WHERE ft.visitor_id = v.id AND ft.organization_id = v.organization_id
                  AND ft.tag_id = ANY(${p.add([...scope.tagIds])}::uuid[]))`,
    );
  }
  return parts.join(' AND ');
}

/**
 * Visitantes da pessoa do escopo: os dela como Responsável e os de `extraIds` (com contato ou
 * movimentação dela no Período). Sem pessoa, não restringe.
 */
function personFilter(p: Params, personId: string | null, extraIds: readonly string[]): string {
  if (personId === null) return '';
  const own = `v.responsible_id = ${p.add(personId)}`;
  if (extraIds.length === 0) return ` AND ${own}`;
  return ` AND (${own} OR v.id = ANY(${p.add([...extraIds])}::uuid[]))`;
}

/**
 * Contatos (notas com `is_contact = true`) do Período, da pessoa do escopo se houver. Sem junção
 * com `visitors` (ver o cabeçalho): `loadReportData` descarta os de visitantes fora do escopo.
 */
async function loadContacts(sql: SqlClient, scope: ReportScope): Promise<ReportContact[]> {
  const p = new Params();
  const org = p.add(scope.orgId);
  const start = p.add(new Date(scope.start));
  const end = p.add(new Date(scope.end));
  const author = scope.personId === null ? '' : ` AND author_id = ${p.add(scope.personId)}`;
  const { rows } = await sql.query<{ id: string; visitor_id: string; author_id: string | null; created_at: unknown }>(
    `SELECT id, visitor_id, author_id, created_at
       FROM notes
      WHERE organization_id = ${org} AND is_contact = true
        AND created_at >= ${start} AND created_at < ${end}${author}`,
    p.values,
  );
  return rows.map((row) => ({
    id: row.id,
    visitorId: row.visitor_id,
    authorId: row.author_id,
    createdAt: toDate(row.created_at, 'created_at'),
  }));
}

/** Movimentações (eventos `moved` com status) do Período, da pessoa do escopo se houver. Sem junção, como os contatos. */
async function loadMovements(sql: SqlClient, scope: ReportScope): Promise<ReportMovement[]> {
  const p = new Params();
  const org = p.add(scope.orgId);
  const start = p.add(new Date(scope.start));
  const end = p.add(new Date(scope.end));
  const actor = scope.personId === null ? '' : ` AND actor_id = ${p.add(scope.personId)}`;
  const { rows } = await sql.query<{
    id: string;
    visitor_id: string;
    from_stage_id: string | null;
    to_position: number | null;
    to_kind: StageKind | null;
    movement_status: MovementStatus;
    from_stage_entered_at: unknown;
    actor_id: string | null;
    created_at: unknown;
  }>(
    `SELECT id, visitor_id, from_stage_id, to_position, to_kind, movement_status, from_stage_entered_at,
            actor_id, created_at
       FROM visitor_events
      WHERE organization_id = ${org} AND type = 'moved' AND movement_status IS NOT NULL
        AND created_at >= ${start} AND created_at < ${end}${actor}`,
    p.values,
  );
  return rows.map((row) => ({
    id: row.id,
    visitorId: row.visitor_id,
    fromStageId: row.from_stage_id,
    toPosition: row.to_position,
    toKind: row.to_kind,
    movementStatus: row.movement_status,
    fromStageEnteredAt: toOptionalDate(row.from_stage_entered_at, 'from_stage_entered_at'),
    actorId: row.actor_id,
    createdAt: toDate(row.created_at, 'created_at'),
  }));
}

type VisitorBase = Omit<ReportVisitor, 'tagIds'>;

/** Visitantes do escopo, sem as tags. */
async function loadVisitors(sql: SqlClient, scope: ReportScope, extraIds: readonly string[]): Promise<VisitorBase[]> {
  const p = new Params();
  const org = p.add(scope.orgId);
  const where = visitorFilter(p, scope, org) + personFilter(p, scope.personId, extraIds);
  const { rows } = await sql.query<{
    id: string;
    workflow_id: string;
    stage_id: string;
    responsible_id: string | null;
    first_visit_date: string;
    stage_entered_at: unknown;
  }>(
    // `to_char`: a data sem depender do fuso da Lambda (o `pg` converteria `date` em Date local).
    `SELECT v.id, v.workflow_id, v.stage_id, v.responsible_id,
            to_char(v.first_visit_date, 'YYYY-MM-DD') AS first_visit_date, v.stage_entered_at
       FROM visitors v
      WHERE ${where}`,
    p.values,
  );
  return rows.map((row) => ({
    id: row.id,
    workflowId: row.workflow_id,
    stageId: row.stage_id,
    responsibleId: row.responsible_id,
    firstVisitDate: row.first_visit_date,
    stageEnteredAt: toDate(row.stage_entered_at, 'stage_entered_at'),
  }));
}

/** Tags dos visitantes de `loadVisitors` (mesmos filtros), por visitante. */
async function loadVisitorTags(
  sql: SqlClient,
  scope: ReportScope,
  extraIds: readonly string[],
): Promise<Map<string, string[]>> {
  const p = new Params();
  const org = p.add(scope.orgId);
  const where = visitorFilter(p, scope, org) + personFilter(p, scope.personId, extraIds);
  const { rows } = await sql.query<{ visitor_id: string; tag_id: string }>(
    `SELECT vt.visitor_id, vt.tag_id
       FROM visitor_tags vt
       JOIN visitors v ON v.id = vt.visitor_id
      WHERE vt.organization_id = ${org} AND ${where}`,
    p.values,
  );
  const byVisitor = new Map<string, string[]>();
  for (const row of rows) {
    const list = byVisitor.get(row.visitor_id);
    if (list === undefined) byVisitor.set(row.visitor_id, [row.tag_id]);
    else list.push(row.tag_id);
  }
  return byVisitor;
}

/** Todas as etapas da organização. */
async function loadStages(sql: SqlClient, orgId: string): Promise<ReportStage[]> {
  const { rows } = await sql.query<{
    id: string;
    workflow_id: string;
    name: string;
    position: number;
    kind: StageKind;
    expected_days: number | null;
  }>('SELECT id, workflow_id, name, position, kind, expected_days FROM stages WHERE organization_id = $1', [orgId]);
  return rows.map((row) => ({
    id: row.id,
    workflowId: row.workflow_id,
    name: row.name,
    position: row.position,
    kind: row.kind,
    expectedDays: row.expected_days,
  }));
}

/** Todos os usuários da organização, em qualquer situação. */
async function loadUsers(sql: SqlClient, orgId: string): Promise<ReportUser[]> {
  const { rows } = await sql.query<{ id: string; name: string }>(
    'SELECT id, name FROM users WHERE organization_id = $1',
    [orgId],
  );
  return rows.map((row) => ({ id: row.id, name: row.name }));
}

/**
 * `ReportData` do escopo (ver o cabeçalho). Rode numa transação só (`withTx`), para que as
 * consultas vejam o mesmo snapshot.
 */
export async function loadReportData(sql: SqlClient, scope: ReportScope): Promise<ReportData> {
  // Contatos e movimentações primeiro: com pessoa no escopo, eles dizem quais visitantes de outros
  // Responsáveis também precisam vir.
  const contacts = await loadContacts(sql, scope);
  const movements = await loadMovements(sql, scope);
  const extraIds =
    scope.personId === null ? [] : [...new Set([...contacts, ...movements].map((r) => r.visitorId))];
  const visitors = await loadVisitors(sql, scope, extraIds);
  const tags = await loadVisitorTags(sql, scope, extraIds);
  const stages = await loadStages(sql, scope.orgId);
  const users = scope.includeUsers ? await loadUsers(sql, scope.orgId) : [];
  // Registros de visitantes que não vieram (não publicados, de outro workflow ou sem as tags) saem.
  const loaded = new Set(visitors.map((v) => v.id));
  return {
    visitors: visitors.map((v) => ({ ...v, tagIds: tags.get(v.id) ?? [] })),
    stages,
    movements: movements.filter((m) => loaded.has(m.visitorId)),
    contacts: contacts.filter((c) => loaded.has(c.visitorId)),
    users,
  };
}

// ---------------------------------------------------------------------------
// Filtros que apontam para registros da organização
// ---------------------------------------------------------------------------

/** `true` se o workflow (ativo ou arquivado) é da organização. */
export async function workflowExists(sql: SqlClient, target: { orgId: string; workflowId: string }): Promise<boolean> {
  const { rows } = await sql.query('SELECT 1 FROM workflows WHERE id = $1 AND organization_id = $2', [
    target.workflowId,
    target.orgId,
  ]);
  return rows.length > 0;
}

/** Quantas das tags (ids sem repetição) são da organização. */
export async function countOrgTags(sql: SqlClient, target: { orgId: string; tagIds: readonly string[] }): Promise<number> {
  if (target.tagIds.length === 0) return 0;
  const { rows } = await sql.query<{ id: string }>(
    'SELECT id FROM tags WHERE organization_id = $1 AND id = ANY($2::uuid[])',
    [target.orgId, [...target.tagIds]],
  );
  return rows.length;
}

/** `true` se o usuário é da organização, em qualquer situação. */
export async function userExists(sql: SqlClient, target: { orgId: string; userId: string }): Promise<boolean> {
  const { rows } = await sql.query('SELECT 1 FROM users WHERE id = $1 AND organization_id = $2', [
    target.userId,
    target.orgId,
  ]);
  return rows.length > 0;
}
