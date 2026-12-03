'use client';

import { useEffect, useRef, useState } from 'react';
import { installWakeInterceptor, WAKE_EVENT } from '@/lib/wake-on-demand';

type Phase = 'idle' | 'waking' | 'ready';

/**
 * Aviso e religamento automático quando a EC2 estava desligada (sob demanda).
 *
 * Fica montado no layout raiz. Se uma chamada do app recebe a página "acordando" do CloudFront,
 * pede para ligar a máquina (POST /__pg/wake), mostra um aviso e acompanha /api/health
 * até o servidor responder. Não altera nenhuma chamada normal: só atua nesse caso.
 */
export function WakeOnDemand() {
  const [phase, setPhase] = useState<Phase>('idle');
  const lastWakeRequest = useRef(0);

  useEffect(() => {
    const requestWake = () => {
      // No máximo um pedido a cada 30 s (o acompanhamento de /api/health também passa por aqui)
      const now = Date.now();
      if (now - lastWakeRequest.current < 30_000) return;
      lastWakeRequest.current = now;
      // Cabeçalho próprio: impede que outro site dispare o religamento (exige preflight de CORS)
      void fetch('/__pg/wake', { method: 'POST', headers: { 'X-PG-Wake': '1' } }).catch(() => {});
    };
    const restore = installWakeInterceptor({
      win: window,
      requestWake,
      onWaking: () => {
        setPhase((p) => (p === 'waking' ? p : 'waking'));
        window.dispatchEvent(new Event(WAKE_EVENT));
      },
    });
    return restore;
  }, []);

  useEffect(() => {
    if (phase !== 'waking') return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        const type = res.headers.get('content-type') ?? '';
        if (!stopped && res.ok && type.includes('application/json')) setPhase('ready');
      } catch {
        // ainda ligando
      }
    }, 5000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== 'ready') return;
    const t = setTimeout(() => setPhase('idle'), 8000);
    return () => clearTimeout(t);
  }, [phase]);

  if (phase === 'idle') return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="wake-banner"
      className="fixed inset-x-0 top-0 z-[100] bg-amber-100 px-4 py-2 text-center text-sm text-amber-900 shadow"
    >
      {phase === 'waking'
        ? 'Servidor desligado por inatividade. Ligando agora (1 a 3 minutos)…'
        : 'Servidor pronto. Pode tentar de novo.'}
    </div>
  );
}
