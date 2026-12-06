export type StageKind = 'open' | 'done' | 'dropped';

export interface Workflow {
  id: string;
  name: string;
  stage_count?: number;
  card_count?: number;
}

export interface Stage {
  id: string;
  workflow_id: string;
  name: string;
  position: number;
  color: string;
  expected_days: number | null;
  kind: StageKind;
}

export interface VisitorCard {
  id: string;
  workflow_id: string;
  stage_id: string;
  group_id: string | null;
  group_name?: string | null;
  full_name: string;
  phone: string | null;
  first_visit_date: string;
  invited_by: string | null;
  notes: string | null;
  stage_entered_at: string;
}

export interface CardEvent {
  id: string;
  type: 'created' | 'moved' | 'note' | 'edited';
  from_stage_name: string | null;
  to_stage_name: string | null;
  note: string | null;
  created_by_name: string | null;
  created_at: string;
}

export interface GroupOption {
  id: string;
  name: string;
}

export const COLOR_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'slate', label: 'Cinza' },
  { value: 'blue', label: 'Azul' },
  { value: 'green', label: 'Verde' },
  { value: 'yellow', label: 'Amarelo' },
  { value: 'orange', label: 'Laranja' },
  { value: 'red', label: 'Vermelho' },
  { value: 'purple', label: 'Roxo' },
  { value: 'pink', label: 'Rosa' },
];

/** Classes completas (o Tailwind precisa enxergar as strings inteiras). */
export const COLOR_CLASSES: Record<string, { header: string; dot: string }> = {
  slate: { header: 'bg-slate-100 text-slate-800', dot: 'bg-slate-500' },
  blue: { header: 'bg-blue-100 text-blue-800', dot: 'bg-blue-500' },
  green: { header: 'bg-green-100 text-green-800', dot: 'bg-green-500' },
  yellow: { header: 'bg-yellow-100 text-yellow-800', dot: 'bg-yellow-500' },
  orange: { header: 'bg-orange-100 text-orange-800', dot: 'bg-orange-500' },
  red: { header: 'bg-red-100 text-red-800', dot: 'bg-red-500' },
  purple: { header: 'bg-purple-100 text-purple-800', dot: 'bg-purple-500' },
  pink: { header: 'bg-pink-100 text-pink-800', dot: 'bg-pink-500' },
};

export const KIND_LABELS: Record<StageKind, string> = {
  open: 'Em andamento',
  done: 'Concluído (integrado)',
  dropped: 'Encerrado (desistiu)',
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Dias completos desde que o card entrou na etapa. */
export function daysInStage(enteredAt: string, now: Date = new Date()): number {
  const entered = new Date(enteredAt).getTime();
  if (Number.isNaN(entered)) return 0;
  return Math.max(0, Math.floor((now.getTime() - entered) / DAY_MS));
}

/** Atrasado: etapa em andamento com prazo e card parado além dele. */
export function isOverdue(stage: Pick<Stage, 'kind' | 'expected_days'>, card: Pick<VisitorCard, 'stage_entered_at'>, now: Date = new Date()): boolean {
  if (stage.kind !== 'open' || !stage.expected_days) return false;
  return daysInStage(card.stage_entered_at, now) > stage.expected_days;
}

export function formatDateBR(value: string | null | undefined): string {
  if (!value) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR');
}
