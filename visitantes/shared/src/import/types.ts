// Tipos da importação de planilha (Req. 12). O portal e a API usam os mesmos.

/** Colunas reconhecidas no cabeçalho, já normalizadas (sem acento, minúsculas). */
export type ImportColumn = 'nome' | 'telefone' | 'endereco';

/** Colunas sem as quais a planilha é recusada (Req. 12.4). */
export type RequiredColumn = Extract<ImportColumn, 'nome' | 'telefone'>;

export type HeaderMapping = {
  /** Índice (base 0) de cada coluna no cabeçalho, ou undefined se ela não aparece. */
  columns: Record<ImportColumn, number | undefined>;
  /** Colunas obrigatórias ausentes, na ordem 'nome', 'telefone'. Vazio quando o arquivo serve. */
  missing: RequiredColumn[];
};

/**
 * Linha lida da planilha, com os valores das células como texto. O portal
 * converte células numéricas (comuns em telefones no XLSX) com `String()`.
 */
export type RawRow = {
  name: string;
  phone: string;
  address?: string | null;
};

export type RowStatus = 'valid' | 'invalid' | 'duplicate';

type ClassifiedRowValues = {
  /** Posição da linha na lista recebida (base 0). */
  index: number;
  /** Nome limpo (`cleanName`), com no máximo `LIMITS.visitorName` caracteres. */
  name: string;
  /** Telefone só com dígitos (pode ser vazio em linha inválida). */
  phone: string;
  /** Endereço limpo, com no máximo `LIMITS.address` caracteres, ou null. */
  address: string | null;
};

/** Linha classificada: válida (sem motivo), inválida ou possível duplicado (com motivo em português). */
export type ClassifiedRow = ClassifiedRowValues &
  ({ status: 'valid'; reason: null } | { status: 'invalid' | 'duplicate'; reason: string });

/** Resumo da importação (Req. 12.12): `created + skipped.invalid + skipped.duplicate === total`. */
export type ImportSummary = {
  total: number;
  created: number;
  skipped: {
    invalid: number;
    /** Duplicados deixados de fora; 0 quando o Gestor escolheu incluí-los. */
    duplicate: number;
  };
};

export type ImportSelection = {
  toCreate: ClassifiedRow[];
  summary: ImportSummary;
};
