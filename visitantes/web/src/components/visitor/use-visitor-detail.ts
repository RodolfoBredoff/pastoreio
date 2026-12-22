// Detalhe do visitante (`GET /api/visitors/:id`) com notas e eventos.
//
// - `reload()` busca de novo sem tirar da tela o que já está lá (depois de mover, editar ou anotar, para
//   o histórico trazer o evento novo). Um pedido novo cancela o anterior, então uma resposta antiga
//   nunca passa por cima de uma mais nova.
// - `update(fn)` aplica na hora o que a API acabou de devolver (visitante salvo, nota nova).
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errorMessage } from '../../api-client';
import type { VisitorDetailJson } from './types';

export type VisitorDetail = {
  status: 'loading' | 'ready' | 'error';
  detail: VisitorDetailJson | null;
  error: string | null;
  /** O visitante não existe mais ou saiu do escopo de quem vê (404). */
  notFound: boolean;
  reload: () => void;
  update: (change: (detail: VisitorDetailJson) => VisitorDetailJson) => void;
};

type State = Pick<VisitorDetail, 'status' | 'detail' | 'error' | 'notFound'>;

export const NOT_FOUND_MESSAGE =
  'Este visitante não foi encontrado. Ele pode ter sido excluído ou atribuído a outra pessoa.';

export function useVisitorDetail(visitorId: string): VisitorDetail {
  const [state, setState] = useState<State>({ status: 'loading', detail: null, error: null, notFound: false });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState((s) => (s.detail === null ? { status: 'loading', detail: null, error: null, notFound: false } : s));
    api.get<VisitorDetailJson>(`/api/visitors/${encodeURIComponent(visitorId)}`, { signal: controller.signal }).then(
      (detail) => {
        if (!controller.signal.aborted) setState({ status: 'ready', detail, error: null, notFound: false });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const notFound = error instanceof ApiError && error.status === 404;
        // Falha ao atualizar em segundo plano (rede, 5xx): fica o que já está na tela.
        setState((s) =>
          s.detail !== null && !notFound
            ? s
            : { status: 'error', detail: null, error: notFound ? NOT_FOUND_MESSAGE : errorMessage(error), notFound },
        );
      },
    );
    return () => controller.abort();
  }, [visitorId, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const update = useCallback((change: (detail: VisitorDetailJson) => VisitorDetailJson) => {
    setState((s) => (s.detail === null ? s : { ...s, detail: change(s.detail) }));
  }, []);

  return { ...state, reload, update };
}
