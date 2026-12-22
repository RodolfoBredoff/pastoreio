// Datas de calendário no fuso da Organização (America/Sao_Paulo).

export const SAO_PAULO_TZ = 'America/Sao_Paulo';

const saoPauloDate = new Intl.DateTimeFormat('en-US', {
  timeZone: SAO_PAULO_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Data de hoje em America/Sao_Paulo no formato 'AAAA-MM-DD' (Req. 6.3).
 * Lança `RangeError` se `now` for uma data inválida.
 */
export function todayInSaoPaulo(now: Date): string {
  if (Number.isNaN(now.getTime())) throw new RangeError('Data inválida');
  let year = '';
  let month = '';
  let day = '';
  for (const part of saoPauloDate.formatToParts(now)) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year.padStart(4, '0')}-${month}-${day}`;
}
