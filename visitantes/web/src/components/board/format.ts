// Textos do card do quadro.

/**
 * Telefone guardado só com dígitos (Req. 6.6) no formato brasileiro de leitura:
 * - 10 ou 11 dígitos: `(11) 3456-7890`, `(11) 98765-4321`;
 * - 12 ou 13 dígitos começando com 55: `+55 (11) 98765-4321`;
 * - outros (DDI de fora ou dado antigo): os dígitos como estão, com `+` se tiver DDI.
 */
export function formatPhone(digits: string): string {
  const national = (d: string) => `(${d.slice(0, 2)}) ${d.slice(2, -4)}-${d.slice(-4)}`;
  if (/^\d{10,11}$/.test(digits)) return national(digits);
  if (/^55\d{10,11}$/.test(digits)) return `+55 ${national(digits.slice(2))}`;
  if (/^\d{12,13}$/.test(digits)) return `+${digits}`;
  return digits;
}

/** Dias completos na etapa atual, como na v1 ("hoje" em vez de 0). */
export function daysInStageLabel(days: number): string {
  if (days <= 0) return 'Entrou hoje';
  return days === 1 ? '1 dia na etapa' : `${days} dias na etapa`;
}
