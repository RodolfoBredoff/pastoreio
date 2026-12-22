import { useEffect, useState } from 'react';

/**
 * Relógio da tela, atualizado a cada minuto. O quadro usa o mesmo instante para os dias na etapa,
 * o selo "Atrasado" e o filtro "Somente atrasados", para os três nunca discordarem.
 */
export function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
