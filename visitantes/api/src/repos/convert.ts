// Conversões dos valores que voltam do banco (pg na Lambda, PGlite com os conversores do pg nos testes).

/** timestamptz (Date, ou texto e número por garantia) em epoch ms. `null` se não for um instante válido. */
export function toEpochMs(value: unknown): number | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === 'string' || typeof value === 'number') {
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}
