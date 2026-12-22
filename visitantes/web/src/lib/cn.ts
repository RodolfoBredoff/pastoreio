/**
 * Junta classes do Tailwind, ignorando valores falsos.
 * Não resolve conflitos (sem tailwind-merge): `className` acrescenta classes, não substitui as do
 * componente. Para mudar tamanho ou cor, use as variantes.
 */
export function cn(...parts: ReadonlyArray<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}
