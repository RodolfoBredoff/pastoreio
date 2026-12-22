// Formatos JSON da API usados pelo quadro (design, "Endpoints"; api/src/routes/workflows.ts e board.ts).
// O portal confia no contrato da API: os tipos só documentam o que chega.
import type { StageKind } from '@visitantes/shared/types';

/** Tag do catálogo (`GET /api/tags`) ou de um card. `color` é um nome da paleta (`COLORS` do shared). */
export type TagJson = { id: string; name: string; color: string };

/** Etapa (`StageJson`), já em ordem de `position` nas respostas da API. */
export type StageJson = {
  id: string;
  name: string;
  position: number;
  color: string;
  expected_days: number | null;
  kind: StageKind;
};

/** `GET /api/workflows`: ativos primeiro, depois os arquivados, cada grupo por nome. */
export type WorkflowJson = { id: string; name: string; archived_at: string | null; stages: StageJson[] };

/**
 * Card do quadro (`CardJson`). O `VisitorJson` de `POST /api/visitors/:id/move` e do detalhe tem
 * estes campos e mais o cadastro.
 */
export type CardJson = {
  id: string;
  stage_id: string;
  full_name: string;
  /** Só dígitos, ou null. */
  phone: string | null;
  responsible_id: string | null;
  responsible_name: string | null;
  tags: TagJson[];
  /** ISO 8601. */
  stage_entered_at: string;
  /** Calculados pela API no instante da requisição; o portal recalcula com o relógio dele. */
  days_in_stage: number;
  overdue: boolean;
};

/** `GET /api/workflows/:id/board`. */
export type BoardJson = {
  workflow: { id: string; name: string; archived_at: string | null };
  stages: StageJson[];
  visitors: CardJson[];
};

/** `GET /api/users/assignable` (só Gestor): quem pode ser Responsável. */
export type UserOption = { id: string; name: string };
