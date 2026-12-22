// Classificação das linhas da planilha (Req. 12.7, 12.8). O portal roda na
// prévia e a API roda de novo na confirmação, com os mesmos telefones
// existentes, e as duas chegam ao mesmo resultado.
//
// Regras, na ordem:
// 1. Inválida: nome vazio depois de limpar os espaços, ou telefone que, só com
//    dígitos, não tem de 10 a 13. Com os dois problemas, o motivo cita ambos.
//    A linha inválida nunca é marcada como duplicada.
// 2. Possível duplicado: telefone já usado por um Visitante do workflow de
//    destino (`existingPhones`, só dígitos, como no banco) ou por uma linha
//    anterior do arquivo que não foi inválida. O telefone de uma linha inválida
//    não conta, porque ela nunca vira Visitante. Se as duas situações valem, o
//    motivo é o do workflow.
// 3. Válida: as demais.
//
// Nome e endereço muito longos não invalidam a linha: são cortados nos limites
// das colunas (`LIMITS.visitorName` e `LIMITS.address`), como faz `cleanName`.

import { cleanName } from '../names';
import { isValidPhone, normalizePhone } from '../phone';
import { LIMITS, MESSAGES } from '../validation';
import type { ClassifiedRow, RawRow } from './types';

export const IMPORT_REASONS = {
  emptyName: 'Nome vazio',
  emptyPhone: 'Telefone vazio',
  invalidPhone: MESSAGES.phone,
  existingPhone: 'Telefone já cadastrado neste workflow',
  repeatedPhone: 'Telefone repetido em uma linha anterior do arquivo',
} as const;

export function classifyRows(rows: readonly RawRow[], existingPhones: ReadonlySet<string>): ClassifiedRow[] {
  const seen = new Set<string>();
  return rows.map((row, index): ClassifiedRow => {
    const name = cleanName(row.name, LIMITS.visitorName);
    const phone = normalizePhone(row.phone);
    const address = cleanName(row.address ?? '', LIMITS.address) || null;
    const values = { index, name, phone, address };

    const problems: string[] = [];
    if (name === '') problems.push(IMPORT_REASONS.emptyName);
    if (phone === '') problems.push(IMPORT_REASONS.emptyPhone);
    else if (!isValidPhone(phone)) problems.push(IMPORT_REASONS.invalidPhone);
    if (problems.length > 0) return { ...values, status: 'invalid', reason: problems.join('; ') };

    const repeated = seen.has(phone);
    seen.add(phone);
    if (existingPhones.has(phone)) return { ...values, status: 'duplicate', reason: IMPORT_REASONS.existingPhone };
    if (repeated) return { ...values, status: 'duplicate', reason: IMPORT_REASONS.repeatedPhone };
    return { ...values, status: 'valid', reason: null };
  });
}
