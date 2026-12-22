// Carga simples de um `GET` da API para a tela, com `reload()`.
// `path` nulo não carrega nada (status `idle`). Ao trocar de `path` ou desmontar, o pedido anterior é
// cancelado e a resposta dele é ignorada. Num `reload()` os dados anteriores continuam na tela até a
// resposta nova chegar.
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../api-client';

export type Resource<T> = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  data: T | undefined;
  /** Mensagem em português, no status `error`. */
  error: string | null;
  reload: () => void;
};

type State<T> = { path: string | null; status: Resource<T>['status']; data: T | undefined; error: string | null };

export function useResource<T>(path: string | null): Resource<T> {
  const [state, setState] = useState<State<T>>({ path, status: path === null ? 'idle' : 'loading', data: undefined, error: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (path === null) {
      setState({ path, status: 'idle', data: undefined, error: null });
      return undefined;
    }
    const controller = new AbortController();
    setState((s) => (s.path === path ? { ...s, status: s.data === undefined ? 'loading' : s.status } : { path, status: 'loading', data: undefined, error: null }));
    api.get<T>(path, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setState({ path, status: 'ready', data, error: null });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ path, status: 'error', data: undefined, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
  }, [path, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  // Entre a troca de `path` e o efeito, não mostra os dados do caminho anterior.
  if (state.path !== path) {
    return { status: path === null ? 'idle' : 'loading', data: undefined, error: null, reload };
  }
  return { status: state.status, data: state.data, error: state.error, reload };
}
