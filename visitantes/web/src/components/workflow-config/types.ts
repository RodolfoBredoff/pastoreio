// Tipos do diálogo de configuração do workflow (tarefa 16.3).
//
// `StageJson` e `WorkflowJson` seguem as respostas de `GET/POST/PATCH /api/workflows` e das rotas de
// etapas (api/src/routes/workflows.ts e stages.ts).
import type { StageKind } from '@visitantes/shared/types';

/** Etapa como a API devolve. */
export type StageJson = {
  id: string;
  name: string;
  /** 0..n-1, na ordem das colunas. */
  position: number;
  /** Uma das `COLORS` de `@visitantes/shared/validation`; outro valor aparece em cinza. */
  color: string;
  /** Prazo esperado em dias (1 a 365) ou `null` sem prazo. */
  expected_days: number | null;
  kind: StageKind;
};

/** Workflow como a API devolve, com as etapas em ordem de posição. */
export type WorkflowJson = {
  id: string;
  name: string;
  /** ISO 8601 quando arquivado; `null` se ativo. */
  archived_at: string | null;
  stages: StageJson[];
};

export type WorkflowChangeType = 'created' | 'renamed' | 'stagesChanged' | 'deleted' | 'archived';

export type WorkflowChangeEvent = {
  type: WorkflowChangeType;
  /**
   * Workflow depois da mudança, como a API devolveu. Em `deleted`, o último estado conhecido pelo
   * diálogo (use o `id` para tirá-lo da lista). Em `archived`, já vem com `archived_at`.
   */
  workflow: WorkflowJson;
};

export type WorkflowConfigDialogProps = {
  open: boolean;
  /** `create`: nome e modelo inicial. `edit`: nome, etapas e remoção do `workflow`. */
  mode: 'create' | 'edit';
  /** Obrigatório em `edit` (sem ele, nada é renderizado). Ignorado em `create`. */
  workflow?: WorkflowJson | null | undefined;
  /** Esc, botão Fechar, Cancelar ou clique fora. Não é chamado enquanto uma gravação está em andamento. */
  onClose: () => void;
  /** Chamado depois de cada gravação aceita pela API. */
  onChanged: (event: WorkflowChangeEvent) => void;
};
