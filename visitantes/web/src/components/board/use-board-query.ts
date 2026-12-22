// Estado do quadro (workflow e filtros) guardado na URL (board-query.ts).
//
// O estado mora num `useState` e é copiado para a URL a cada mudança, com `replace` (sem criar
// entradas no histórico a cada letra digitada). Não dá para ler o campo de busca direto da URL: o
// `<BrowserRouter>` aplica a navegação dentro de uma transição, e um campo controlado por ela perderia
// letras ao digitar rápido.
//
// Se a URL mudar por fora (por exemplo, clique em "Quadro" no menu, que vai para `/`), o estado é
// lido de novo dela. As URLs escritas por este hook ficam numa fila para não serem confundidas com
// mudanças de fora, mesmo quando a transição pula estados intermediários.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { NO_FILTERS, readBoardQuery, writeBoardQuery, type BoardFilters, type BoardQuery } from './board-query';

export type BoardQueryControls = {
  query: BoardQuery;
  /** Troca o workflow, mantendo os filtros. */
  setWorkflowId: (workflowId: string) => void;
  setFilters: (patch: Partial<BoardFilters>) => void;
  clearFilters: () => void;
};

function canonical(query: BoardQuery): string {
  return writeBoardQuery(new URLSearchParams(), query).toString();
}

export function useBoardQuery(): BoardQueryControls {
  const [params, setParams] = useSearchParams();
  const search = params.toString();
  const [query, setQuery] = useState<BoardQuery>(() => readBoardQuery(params));
  /** URLs pedidas por este hook que a navegação ainda não confirmou. */
  const written = useRef<string[]>([]);
  /** Última URL pedida por este hook ou vinda de fora. */
  const requested = useRef(search);

  useEffect(() => {
    const index = written.current.indexOf(search);
    if (index >= 0) {
      written.current.splice(0, index + 1);
      return;
    }
    written.current = [];
    requested.current = search;
    const fromUrl = readBoardQuery(new URLSearchParams(search));
    // Mesmo conteúdo (por exemplo, na primeira renderização): mantém o objeto e o texto da busca.
    setQuery((current) => (canonical(current) === canonical(fromUrl) ? current : fromUrl));
  }, [search]);

  const update = useCallback(
    (next: BoardQuery) => {
      setQuery(next);
      const nextParams = writeBoardQuery(params, next);
      const nextSearch = nextParams.toString();
      if (nextSearch === requested.current) return;
      requested.current = nextSearch;
      written.current.push(nextSearch);
      setParams(nextParams, { replace: true });
    },
    [params, setParams],
  );

  const setWorkflowId = useCallback((workflowId: string) => update({ ...query, workflowId }), [query, update]);
  const setFilters = useCallback((patch: Partial<BoardFilters>) => update({ ...query, ...patch }), [query, update]);
  const clearFilters = useCallback(() => update({ ...query, ...NO_FILTERS }), [query, update]);

  return { query, setWorkflowId, setFilters, clearFilters };
}
