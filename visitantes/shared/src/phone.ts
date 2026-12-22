// Telefones: o sistema guarda só dígitos (Req. 6.6) e aceita de 10 a 13 (Req. 6.5).
// 10 ou 11 dígitos: DDD + número brasileiro. 12 ou 13: já com o código do país.

export const PHONE_MIN_DIGITS = 10;
export const PHONE_MAX_DIGITS = 13;

/** Remove tudo que não é dígito ASCII (0-9). Idempotente. */
export function normalizePhone(raw: string): string {
  return raw.replace(/[^0-9]/g, '');
}

/** Verdadeiro se o texto tem só dígitos ASCII e de 10 a 13 deles. */
export function isValidPhone(digits: string): boolean {
  return /^[0-9]+$/.test(digits) && digits.length >= PHONE_MIN_DIGITS && digits.length <= PHONE_MAX_DIGITS;
}
