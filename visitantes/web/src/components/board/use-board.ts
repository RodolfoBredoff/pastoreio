// Quadro de um workflow: carga de `GET /api/workflows/:id/board` e movimentação otimista
// (design, "Portal_Visitantes" e "Error Handling"; Req. 10.1, 10.3, 10.4, 10.6).
//
// `move(visitorId, stageId)`:
// 1. ignora o pedido se o card já está em movimentação (clique duplo, arraste repetido), se já está
//    na etapa ou se a etapa não é deste quadro;
// 2. põe o card na etapa nova na hora, com entrada "agora" (0 dias, sem "Atrasado");
// 3. chama `POST /api/visitors/:id/move { stage_id }`;
// 4. deu certo: troca o card pela versão da resposta (`VisitorJson`, que tem os campos do card),
//    com a data de entrada e as tags que a API gravou;
// 5. deu errado (qualquer erro, Req. 10.6): devolve o card à etapa e à posição em que estava e guarda
//    a mensagem da API em `moveError` para a tela mostrar.
// Respostas que chegam depois de trocar de workflow ou recarregar o quadro são ignoradas.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../../api-client';
import { cardFromVisitor, moveCard, replaceCard, restoreCard } from './board-model';
import type { BoardJson, CardJson } from './types';

export type MoveError = { visitorId: string; visitorName: string; message: string };

export type BoardControls = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  board: BoardJson | null;
  /** Erro da carga, em português. */
  error: string | null;
  /** Carrega o quadro de novo (o atual continua na tela até a resposta chegar). */
  reload: () => void;
  move: (visitorId: string, toStageId: string) => Promise<void>;
  /** Cards com movimentação em andamento. */
  pendingIds: ReadonlySet<string>;
  moveError: MoveError | null;
  dismissMoveError: () => void;
  /** Última movimentação confirmada, em texto, para o aviso de leitor de tela. */
  announcement: string;
  /** Atualiza um card com a versão devolvida pela API (por exemplo, depois de editar o visitante). */
  applyVisitor: (visitor: CardJson) => void;
};

type State = { workflowId: string | null; status: BoardControls['status']; board: BoardJson | null; error: string | null };

const EMPTY_SET: ReadonlySet<string> = new Set();

export function useBoard(workflowId: string | null): BoardControls {
  const [state, setState] = useState<State>({
    workflowId,
    status: workflowId === null ? 'idle' : 'loading',
    board: null,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(EMPTY_SET);
  const [moveError, setMoveError] = useState<MoveError | null>(null);
  const [announcement, setAnnouncement] = useState('');
  // A checagem de "já em movimentação" precisa ver o clique anterior antes da próxima renderização.
  const pending = useRef(new Set<string>());
  // Muda a cada carga: respostas de movimentações de uma carga anterior são descartadas.
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    pending.current = new Set();
    setPendingIds(EMPTY_SET);
    setMoveError(null);
    if (workflowId === null) {
      setState({ workflowId, status: 'idle', board: null, error: null });
      return undefined;
    }
    const controller = new AbortController();
    setState((s) =>
      s.workflowId === workflowId && s.board !== null ? s : { workflowId, status: 'loading', board: null, error: null },
    );
    api.get<BoardJson>(`/api/workflows/${encodeURIComponent(workflowId)}/board`, { signal: controller.signal }).then(
      (board) => {
        if (controller.signal.aborted || current !== generation.current) return;
        setState({ workflowId, status: 'ready', board, error: null });
      },
      (error: unknown) => {
        if (controller.signal.aborted || current !== generation.current) return;
        setState({ workflowId, status: 'error', board: null, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
  }, [workflowId, attempt]);

  const updateCards = useCallback((change: (cards: readonly CardJson[]) => CardJson[]) => {
    setState((s) => (s.board === null ? s : { ...s, board: { ...s.board, visitors: change(s.board.visitors) } }));
  }, []);

  const setPending = (visitorId: string, on: boolean) => {
    if (on) pending.current.add(visitorId);
    else pending.current.delete(visitorId);
    setPendingIds(new Set(pending.current));
  };

  const board = state.workflowId === workflowId ? state.board : null;

  const move = async (visitorId: string, toStageId: string) => {
    if (board === null || pending.current.has(visitorId)) return;
    const index = board.visitors.findIndex((c) => c.id === visitorId);
    const previous = board.visitors[index];
    if (previous === undefined || previous.stage_id === toStageId) return;
    if (!board.stages.some((s) => s.id === toStageId)) return;

    const current = generation.current;
    setPending(visitorId, true);
    setMoveError(null);
    updateCards((cards) => moveCard(cards, visitorId, toStageId, new Date()));
    try {
      const { visitor } = await api.post<{ visitor: CardJson }>(
        `/api/visitors/${encodeURIComponent(visitorId)}/move`,
        { stage_id: toStageId },
      );
      if (current !== generation.current) return;
      const card = cardFromVisitor(visitor);
      updateCards((cards) => replaceCard(cards, card));
      const stage = board.stages.find((s) => s.id === card.stage_id);
      setAnnouncement(`${card.full_name} foi para a etapa ${stage?.name ?? ''}.`);
    } catch (error) {
      if (current !== generation.current) return;
      updateCards((cards) => restoreCard(cards, previous, index));
      setMoveError({ visitorId, visitorName: previous.full_name, message: errorMessage(error) });
    } finally {
      if (current === generation.current) setPending(visitorId, false);
    }
  };

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const dismissMoveError = useCallback(() => setMoveError(null), []);
  const applyVisitor = useCallback(
    (visitor: CardJson) => updateCards((cards) => replaceCard(cards, cardFromVisitor(visitor))),
    [updateCards],
  );

  const status: BoardControls['status'] =
    state.workflowId === workflowId ? state.status : workflowId === null ? 'idle' : 'loading';
  return {
    status,
    board,
    error: state.workflowId === workflowId ? state.error : null,
    reload,
    move,
    pendingIds,
    moveError,
    dismissMoveError,
    announcement,
    applyVisitor,
  };
}
