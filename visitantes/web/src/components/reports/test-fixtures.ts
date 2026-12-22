// Dados de exemplo para os testes dos relatórios (não entra no build: só os testes importam).
// Os ids são GUIDs porque a página valida os filtros com o esquema da API.
import type { Report } from '@visitantes/shared/reports/compute';
import type { TagJson, WorkflowJson } from '../board/types';
import type { ManagedUser } from '../users/user-types';

export const WF_MAIN_ID = '0a000000-0000-4000-8000-000000000001';
export const WF_YOUTH_ID = '0a000000-0000-4000-8000-000000000002';
export const WF_OLD_ID = '0a000000-0000-4000-8000-000000000003';

export const WF_MAIN: WorkflowJson = {
  id: WF_MAIN_ID,
  name: 'Integração',
  archived_at: null,
  stages: [
    { id: '0b000000-0000-4000-8000-000000000001', name: 'Primeira visita', position: 0, color: 'blue', expected_days: 3, kind: 'open' },
    { id: '0b000000-0000-4000-8000-000000000002', name: 'Contato feito', position: 1, color: 'green', expected_days: null, kind: 'open' },
    { id: '0b000000-0000-4000-8000-000000000003', name: 'Integrado', position: 2, color: 'purple', expected_days: null, kind: 'done' },
  ],
};
export const WF_YOUTH: WorkflowJson = {
  id: WF_YOUTH_ID,
  name: 'Jovens',
  archived_at: null,
  stages: [{ id: '0b000000-0000-4000-8000-000000000011', name: 'Primeira visita', position: 0, color: 'orange', expected_days: null, kind: 'open' }],
};
export const WF_OLD: WorkflowJson = {
  id: WF_OLD_ID,
  name: 'Campanha 2024',
  archived_at: '2025-01-10T12:00:00.000Z',
  stages: [{ id: '0b000000-0000-4000-8000-000000000021', name: 'Visita', position: 0, color: 'slate', expected_days: null, kind: 'open' }],
};

export const TAG_JOVEM: TagJson = { id: '0c000000-0000-4000-8000-000000000001', name: 'Jovem', color: 'orange' };
export const TAG_CASAL: TagJson = { id: '0c000000-0000-4000-8000-000000000002', name: 'Casal', color: 'pink' };

export const USER_ANA_ID = '0d000000-0000-4000-8000-000000000001';
export const USER_BRUNO_ID = '0d000000-0000-4000-8000-000000000002';

/** `GET /api/users` (formato de `/usuarios`). */
export const USERS: ManagedUser[] = [
  { id: USER_BRUNO_ID, name: 'Bruno Lima', email: 'bruno@igreja.org', phone: null, role: 'acolhedor', status: 'deactivated', created_at: null, last_seen_at: null },
  { id: USER_ANA_ID, name: 'Ana Souza', email: 'ana@igreja.org', phone: null, role: 'acolhedor', status: 'active', created_at: null, last_seen_at: null },
];

const [S1, S2, S3] = WF_MAIN.stages.map((s) => s.id) as [string, string, string];
const Y1 = WF_YOUTH.stages[0]?.id ?? '';

/** Relatório de dezembro de 2025 com números de exemplo; `overrides` troca campos inteiros. */
export function makeReport(overrides: Partial<Report> = {}): Report {
  return {
    period: { preset: 'month', from: '2025-12-01', to: '2025-12-31' },
    empty: false,
    participants: 12,
    newVisitors: 7,
    visitorsByStage: [
      { stageId: S1, workflowId: WF_MAIN_ID, name: 'Primeira visita', position: 0, count: 4 },
      { stageId: S2, workflowId: WF_MAIN_ID, name: 'Contato feito', position: 1, count: 2 },
      { stageId: S3, workflowId: WF_MAIN_ID, name: 'Integrado', position: 2, count: 1 },
      { stageId: Y1, workflowId: WF_YOUTH_ID, name: 'Primeira visita', position: 0, count: 0 },
    ],
    movementsByStatus: { avancou: 5, retrocedeu: 1, concluiu: 2, encerrou: 1 },
    movementsTotal: 9,
    newBySubperiod: [
      { from: '2025-12-01', to: '2025-12-07', count: 2 },
      { from: '2025-12-08', to: '2025-12-14', count: 1 },
      { from: '2025-12-15', to: '2025-12-21', count: 3 },
      { from: '2025-12-22', to: '2025-12-28', count: 1 },
      { from: '2025-12-29', to: '2025-12-31', count: 0 },
    ],
    returnRate: { count: 3, percent: (3 * 100) / 7 },
    integrationRate: { count: 1, percent: 100 / 7 },
    dropoutRate: { count: 0, percent: 0 },
    contacts: { total: 10, medianDaysToFirstContact: 2.5, firstContactWithin7Days: { count: 5, percent: (5 * 100) / 7 } },
    averageDaysByStage: [
      { stageId: S1, name: 'Primeira visita', movements: 6, averageDays: 2.25 },
      { stageId: '0b000000-0000-4000-8000-0000000000ff', name: null, movements: 1, averageDays: 10 },
    ],
    overdue: 3,
    byResponsible: [
      { userId: USER_ANA_ID, name: 'Ana Souza', assigned: 5, contacts: 7, movements: 6, overdue: 2 },
      { userId: '0d000000-0000-4000-8000-0000000000ff', name: null, assigned: 0, contacts: 1, movements: 0, overdue: 0 },
      { userId: null, name: null, assigned: 2, contacts: 2, movements: 3, overdue: 1 },
    ],
    ...overrides,
  };
}

/** Relatório vazio (Req. 13.17), como a API devolve quando nada passa nos filtros. */
export function emptyReport(overrides: Partial<Report> = {}): Report {
  return makeReport({
    empty: true,
    participants: 0,
    newVisitors: 0,
    visitorsByStage: [],
    movementsByStatus: { avancou: 0, retrocedeu: 0, concluiu: 0, encerrou: 0 },
    movementsTotal: 0,
    newBySubperiod: [],
    returnRate: { count: 0, percent: null },
    integrationRate: { count: 0, percent: null },
    dropoutRate: { count: 0, percent: null },
    contacts: { total: 0, medianDaysToFirstContact: null, firstContactWithin7Days: { count: 0, percent: null } },
    averageDaysByStage: [],
    overdue: 0,
    byResponsible: null,
    ...overrides,
  });
}
