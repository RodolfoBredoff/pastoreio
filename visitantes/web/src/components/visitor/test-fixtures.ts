// Dados de exemplo para os testes do diálogo do visitante (não entra no build: só os testes importam).
// Os ids são uuids porque o formulário valida com os esquemas do shared antes de enviar.
import type { StageJson, TagJson } from '../board/types';
import type { EventJson, NoteJson, VisitorJson } from './types';

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const ORG_ID = uuid(900);
export const GESTOR_ID = uuid(301);
export const ACOLHEDOR_ID = uuid(302);
export const PAULA_ID = uuid(303);

const org = { id: ORG_ID, name: 'Igreja Central' };
export const GESTOR = { user: { id: GESTOR_ID, name: 'Maria Gestora', email: 'maria@igreja.org', role: 'gestor' }, organization: org };
export const ACOLHEDOR = {
  user: { id: ACOLHEDOR_ID, name: 'João Acolhedor', email: 'joao@igreja.org', role: 'acolhedor' },
  organization: org,
};

export const ASSIGNABLE = [
  { id: ACOLHEDOR_ID, name: 'João Acolhedor' },
  { id: GESTOR_ID, name: 'Maria Gestora' },
  { id: PAULA_ID, name: 'Paula Acolhedora' },
];

export const WORKFLOW = { id: uuid(100), name: 'Integração', archived_at: null };

export const STAGES: StageJson[] = [
  { id: uuid(1), name: 'Primeira visita', position: 0, color: 'blue', expected_days: 3, kind: 'open' },
  { id: uuid(2), name: 'Contato feito', position: 1, color: 'green', expected_days: null, kind: 'open' },
  { id: uuid(3), name: 'Integrado', position: 2, color: 'purple', expected_days: null, kind: 'done' },
];

export const TAG_JOVEM: TagJson = { id: uuid(201), name: 'Jovem', color: 'orange' };
export const TAG_CASAL: TagJson = { id: uuid(202), name: 'Casal', color: 'pink' };

export function makeVisitor(overrides: Partial<VisitorJson> = {}): VisitorJson {
  const stage = STAGES.find((s) => s.id === (overrides.stage_id ?? STAGES[0]?.id)) ?? (STAGES[0] as StageJson);
  return {
    id: uuid(500),
    stage_id: stage.id,
    full_name: 'Ana Souza',
    phone: '11987654321',
    responsible_id: ACOLHEDOR_ID,
    responsible_name: 'João Acolhedor',
    tags: [TAG_JOVEM],
    stage_entered_at: '2026-02-20T13:00:00.000Z',
    days_in_stage: 0,
    overdue: false,
    workflow: WORKFLOW,
    stage,
    email: 'ana@example.com',
    address: 'Rua das Flores, 10',
    first_visit_date: '2026-02-20',
    origin: 'Convite da Carla',
    notes: null,
    created_by: GESTOR_ID,
    created_by_name: 'Maria Gestora',
    created_at: '2026-02-20T13:00:00.000Z',
    updated_at: '2026-02-20T13:00:00.000Z',
    ...overrides,
  };
}

export function makeNote(note: Pick<NoteJson, 'id' | 'body' | 'created_at'> & Partial<NoteJson>): NoteJson {
  return { author_id: GESTOR_ID, author_name: 'Maria Gestora', is_contact: false, channel: null, edited_at: null, ...note };
}

export function makeEvent(event: Pick<EventJson, 'id' | 'type' | 'created_at'> & Partial<EventJson>): EventJson {
  return {
    origin: 'manual',
    from_stage_id: null,
    to_stage_id: null,
    from_stage_name: null,
    to_stage_name: null,
    from_position: null,
    to_position: null,
    to_kind: null,
    movement_status: null,
    from_stage_entered_at: null,
    from_responsible_name: null,
    to_responsible_name: null,
    actor_id: GESTOR_ID,
    actor_name: 'Maria Gestora',
    ...event,
  };
}
