// Dados de exemplo para os testes do quadro (não entra no build: só os testes importam).
import type { BoardJson, CardJson, StageJson, TagJson, WorkflowJson } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Instante de `days` dias completos atrás (mais um minuto, para não cair na borda). */
export function daysAgo(days: number, now = Date.now()): string {
  return new Date(now - days * DAY_MS - 60_000).toISOString();
}

export const STAGES: StageJson[] = [
  { id: 's1', name: 'Primeira visita', position: 0, color: 'blue', expected_days: 3, kind: 'open' },
  { id: 's2', name: 'Contato feito', position: 1, color: 'green', expected_days: null, kind: 'open' },
  { id: 's3', name: 'Integrado', position: 2, color: 'purple', expected_days: null, kind: 'done' },
];

export const TAG_JOVEM: TagJson = { id: 't-jovem', name: 'Jovem', color: 'orange' };
export const TAG_CASAL: TagJson = { id: 't-casal', name: 'Casal', color: 'pink' };

export function makeCard(card: Pick<CardJson, 'id' | 'stage_id' | 'full_name'> & Partial<CardJson>): CardJson {
  return {
    phone: null,
    responsible_id: null,
    responsible_name: null,
    tags: [],
    stage_entered_at: daysAgo(0),
    days_in_stage: 0,
    overdue: false,
    ...card,
  };
}

/** Na primeira etapa (prazo de 3 dias) há 5 dias: Atrasado. */
export const ANA = makeCard({
  id: 'v-ana',
  stage_id: 's1',
  full_name: 'Ana Souza',
  phone: '11987654321',
  responsible_id: 'u-acolhedor',
  responsible_name: 'João Acolhedor',
  tags: [TAG_JOVEM],
  stage_entered_at: daysAgo(5),
  days_in_stage: 5,
  overdue: true,
});

export const BRUNO = makeCard({
  id: 'v-bruno',
  stage_id: 's1',
  full_name: 'Bruno Lima',
  stage_entered_at: daysAgo(1),
  days_in_stage: 1,
});

/** Etapa sem prazo: nunca Atrasado, mesmo com 10 dias. */
export const CARLA = makeCard({
  id: 'v-carla',
  stage_id: 's2',
  full_name: 'Carla Dias',
  phone: '5521912345678',
  responsible_id: 'u-gestor',
  responsible_name: 'Maria Gestora',
  tags: [TAG_CASAL],
  stage_entered_at: daysAgo(10),
  days_in_stage: 10,
});

export const WF_MAIN: WorkflowJson = { id: 'wf-1', name: 'Integração', archived_at: null, stages: STAGES };
export const WF_NO_STAGES: WorkflowJson = { id: 'wf-2', name: 'Jovens', archived_at: null, stages: [] };
export const WF_ARCHIVED: WorkflowJson = {
  id: 'wf-old',
  name: 'Páscoa 2025',
  archived_at: '2026-01-10T12:00:00.000Z',
  stages: STAGES,
};

export function boardOf(workflow: WorkflowJson, visitors: CardJson[]): BoardJson {
  return {
    workflow: { id: workflow.id, name: workflow.name, archived_at: workflow.archived_at },
    stages: workflow.stages,
    visitors,
  };
}
