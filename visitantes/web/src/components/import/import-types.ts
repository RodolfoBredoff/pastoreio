// Formatos JSON das rotas de importação (api/src/routes/imports.ts) e textos da tela.
import type { ClassifiedRow, ImportSummary, RowStatus } from '@visitantes/shared/import/types';

export const PREVIEW_PATH = '/api/imports/preview';
export const RUN_PATH = '/api/imports';

export type PreviewCounts = { total: number; valid: number; invalid: number; duplicate: number };

/** `POST /api/imports/preview` → 200. */
export type PreviewJson = { rows: ClassifiedRow[]; counts: PreviewCounts };

/** `POST /api/imports` → 201. `created + skipped.invalid + skipped.duplicate === total`. */
export type ImportResultJson = ImportSummary & { import_id: string };

export const STATUS_LABELS: Record<RowStatus, string> = {
  valid: 'Válida',
  invalid: 'Inválida',
  duplicate: 'Duplicada',
};

/** Classes do selo de cada situação (verde, vermelho e âmbar, como nos avisos do portal). */
export const STATUS_BADGE_CLASSES: Record<RowStatus, string> = {
  valid: 'border-green-200 bg-green-100 text-green-800',
  invalid: 'border-red-200 bg-red-100 text-red-800',
  duplicate: 'border-amber-200 bg-amber-100 text-amber-900',
};

/** Linhas que a confirmação vai criar, pela prévia: válidas e, se escolhido, os duplicados. */
export function rowsToCreate(counts: PreviewCounts, includeDuplicates: boolean): number {
  return counts.valid + (includeDuplicates ? counts.duplicate : 0);
}

const numberFormat = new Intl.NumberFormat('pt-BR');

export function formatCount(n: number): string {
  return numberFormat.format(n);
}

/** "1 visitante" / "2 visitantes". */
export function plural(n: number, singular: string, pluralForm: string): string {
  return `${formatCount(n)} ${n === 1 ? singular : pluralForm}`;
}
