// Modelo inicial de etapas, oferecido ao criar um workflow (Req. 5.2).
//
// Única definição do modelo: a API grava estas etapas no `POST /api/workflows` com
// `useTemplate: true`, o portal pode mostrá-las no diálogo de criação e as fábricas de teste da API
// usam a mesma lista. Nomes e tipos vêm da Req. 5.2; cores e prazos são os do modelo da v1
// (`STARTER_STAGES` em lib/visitor-workflow.ts do Pastoreio).
import type { Color } from './validation';
import type { StageKind } from './types';

export type TemplateStage = {
  readonly name: string;
  readonly kind: StageKind;
  readonly color: Color;
  /** Prazo esperado em dias, ou `null` sem prazo. */
  readonly expectedDays: number | null;
};

/** Etapas do modelo inicial, na ordem das posições 0, 1, 2... */
export const WORKFLOW_TEMPLATE_STAGES: readonly TemplateStage[] = [
  { name: 'Primeira visita', kind: 'open', color: 'blue', expectedDays: 3 },
  { name: 'Contato feito', kind: 'open', color: 'yellow', expectedDays: 7 },
  { name: 'Voltou ao grupo', kind: 'open', color: 'orange', expectedDays: 14 },
  { name: 'Integrado', kind: 'done', color: 'green', expectedDays: null },
  { name: 'Desistiu', kind: 'dropped', color: 'red', expectedDays: null },
];
