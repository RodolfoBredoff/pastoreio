import { isValidPhone, normalizePhone } from './phone';

/**
 * Link_WhatsApp de um telefone (Req. 7.2, 7.3).
 * - 10 ou 11 dígitos: número brasileiro sem DDI, recebe o prefixo 55.
 * - 12 ou 13 dígitos: já tem o DDI e vai sem mudança.
 *
 * Aceita o telefone com ou sem máscara. Devolve `null` quando o telefone não é
 * válido (por exemplo, dado antigo fora do formato), para o portal não mostrar
 * um link quebrado.
 */
export function whatsappLink(phone: string): string | null {
  const digits = normalizePhone(phone);
  if (!isValidPhone(digits)) return null;
  return digits.length <= 11 ? `https://wa.me/55${digits}` : `https://wa.me/${digits}`;
}
