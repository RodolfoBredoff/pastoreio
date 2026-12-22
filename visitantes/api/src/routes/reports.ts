// Relatórios (design, "Relatórios (`computeReport`)" e "Endpoints"; Req. 13.1–13.6).
//
// `GET /api/reports` (Gestor e Acolhedor, Req. 13.1) → 200 com o `Report` de
// shared/reports/compute.ts como está (só textos, números, booleanos, `null` e listas).
//
// Query string (esquema `reportQuerySchema` de shared/validation.ts, que o portal também usa):
// - `workflow_id`: um workflow da organização (ativo ou arquivado); ausente = todos.
// - `tag_ids`: tags da organização; o visitante precisa ter pelo menos uma. Chave repetida
//   (`tag_ids=a&tag_ids=b`, como o `api-client` do portal manda) ou separada por vírgula.
// - `preset`: `week`, `month` (padrão), `year` ou `custom` (Req. 13.4).
//   - `week`, `month` e `year`: o Período que contém `ref` ('AAAA-MM-DD'; padrão: hoje em
//     America/Sao_Paulo no instante da requisição). Mandar `from` ou `to` com eles dá 422.
//   - `custom`: `from` e `to` obrigatórios, as duas datas incluídas; `ref` é ignorada.
// - `responsible_id`: só para o Gestor (Req. 13.5). Um usuário da organização em qualquer situação.
// Valor vazio conta como ausente; parâmetro desconhecido é ignorado.
//
// Respostas de erro, nesta ordem:
// - Acolhedor com `responsible_id` (qualquer valor, até o próprio id) → 403 "Você não tem
//   permissão para executar esta ação." (`report.filterByResponsible` na matriz, Req. 13.5).
// - Formato inválido → 422 com a mensagem em português e `field` (Req. 16.2).
// - `workflow_id`, `tag_ids` ou `responsible_id` que não são da organização (inexistentes ou de
//   outra) → 422 com `field` e a mesma mensagem nos dois casos, sem revelar se o id existe em outra
//   organização (Req. 2.4). Os dados de outra organização nunca são carregados.
//
// Escopo por perfil (Req. 13.2, 13.3) e filtros (13.6): `computeReport` aplica tudo. A carga
// (repos/reports.ts) só corta no SQL o que ele descartaria, numa transação só.
import { todayInSaoPaulo } from '@visitantes/shared/dates';
import { authorize } from '@visitantes/shared/policy';
import { computeReport, type ReportFilters } from '@visitantes/shared/reports/compute';
import { periodBounds, resolvePeriod, type Period } from '@visitantes/shared/reports/periods';
import { reportQueryInput, reportQuerySchema, REPORT_MESSAGES, type ReportQuery } from '@visitantes/shared/validation';
import { getDb, type SqlClient } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { assertAllowed, ERROR_MESSAGES, httpError, parseOrThrow } from '../errors.ts';
import { json } from '../http.ts';
import { countOrgTags, loadReportData, userExists, workflowExists } from '../repos/reports.ts';
import type { RouteHandler } from '../router.ts';
import { sessionOf } from './workflows.ts';

/** Período dos filtros. O esquema já validou as datas; o `RangeError` aqui é só defesa. */
function periodOf(query: ReportQuery, now: Date): Period {
  try {
    return resolvePeriod(query.preset, query.ref ?? todayInSaoPaulo(now), query.from, query.to);
  } catch (error) {
    if (error instanceof RangeError) {
      throw httpError.validation(error.message, query.preset === 'custom' ? 'from' : 'ref');
    }
    throw error;
  }
}

/** 422 se algum filtro aponta para um registro que não é da organização. */
async function assertFilterReferences(sql: SqlClient, orgId: string, query: ReportQuery): Promise<void> {
  if (query.workflow_id !== undefined && !(await workflowExists(sql, { orgId, workflowId: query.workflow_id }))) {
    throw httpError.validation(REPORT_MESSAGES.workflow, 'workflow_id');
  }
  const tagIds = query.tag_ids ?? [];
  if (tagIds.length > 0 && (await countOrgTags(sql, { orgId, tagIds })) !== tagIds.length) {
    throw httpError.validation(ERROR_MESSAGES.invalidTag, 'tag_ids');
  }
  if (query.responsible_id !== undefined && !(await userExists(sql, { orgId, userId: query.responsible_id }))) {
    throw httpError.validation(REPORT_MESSAGES.responsible, 'responsible_id');
  }
}

/** `GET /api/reports`: indicadores e gráficos do escopo do ator. */
export const reportsRoute: RouteHandler = async (ctx) => {
  const { actor } = sessionOf(ctx);
  const raw = reportQueryInput(ctx.query);
  if (raw['responsible_id'] !== undefined) {
    assertAllowed(authorize(actor, 'report.filterByResponsible', { orgId: actor.orgId }));
  }
  const query = parseOrThrow(reportQuerySchema, raw);
  const now = new Date(ctx.now);
  const period = periodOf(query, now);
  const bounds = periodBounds(period);
  const isGestor = actor.role === 'gestor';
  const filters: ReportFilters = {
    period,
    workflowId: query.workflow_id ?? null,
    tagIds: query.tag_ids ?? [],
    responsibleId: isGestor ? (query.responsible_id ?? null) : null,
  };

  const data = await withTx(getDb(), async (tx) => {
    await assertFilterReferences(tx, actor.orgId, query);
    return loadReportData(tx, {
      orgId: actor.orgId,
      workflowId: filters.workflowId ?? null,
      tagIds: filters.tagIds ?? [],
      // Qualquer perfil que não seja Gestor vê só o próprio trabalho, como em `computeReport`.
      personId: isGestor ? (filters.responsibleId ?? null) : actor.userId,
      start: bounds.start,
      end: bounds.end,
      includeUsers: isGestor,
    });
  });
  return json(200, computeReport(data, filters, actor, now));
};
