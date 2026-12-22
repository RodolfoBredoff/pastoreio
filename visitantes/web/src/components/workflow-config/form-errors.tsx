// Onde mostrar um erro nos formulários do diálogo do workflow: embaixo do campo ou no aviso geral.
import { ApiError, errorMessage } from '../../api-client';

export type FormErrorInfo = { field: string | null; message: string };

/**
 * Erro da API ou do esquema para o formulário. 409 nas rotas de workflow e etapa é nome repetido
 * (violação de unicidade), então vai para o campo `name`; 422 vai para o campo que a API informou.
 * O resto (403, 404, 503, rede) fica sem campo.
 */
export function formError(error: unknown, fields: readonly string[]): FormErrorInfo {
  const message = errorMessage(error);
  if (error instanceof ApiError) {
    if (error.status === 409 && fields.includes('name')) return { field: 'name', message };
    if (error.status === 422 && error.field !== null && fields.includes(error.field)) {
      return { field: error.field, message };
    }
  }
  return { field: null, message };
}

/** Erro de validação local (`parseInput`) no mesmo formato. */
export function parseError(result: { message: string; field: string | null }, fields: readonly string[]): FormErrorInfo {
  return { field: result.field !== null && fields.includes(result.field) ? result.field : null, message: result.message };
}

/** Mensagem embaixo do campo, ligada a ele por `aria-describedby`. */
export function FieldError({ id, message }: { id: string; message: string | null | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="text-sm text-destructive">
      {message}
    </p>
  );
}

/** Aviso de erro de um formulário inteiro. */
export function FormAlert({ message }: { message: string | null }) {
  if (message === null) return null;
  return (
    <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {message}
    </p>
  );
}
