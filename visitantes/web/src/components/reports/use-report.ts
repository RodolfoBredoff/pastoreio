// Carga de `GET /api/reports` para a página (Req. 13.6): a cada troca de filtros, o pedido anterior é
// cancelado (`AbortController`) e a resposta dele, ignorada. O relatório anterior continua disponível
// (`stale`) até o novo chegar, para a tela não piscar; a página o mostra esmaecido.
import type { Report } from '@visitantes/shared/reports/compute';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errorMessage, type QueryValue } from '../../api-client';

export type ReportLoadError = { status: number; message: string; field: string | null };

export type ReportResource = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** Último relatório recebido; durante a carga de outros filtros, é o dos filtros anteriores. */
  report: Report | undefined;
  /** `true` quando `report` não é dos filtros atuais. */
  stale: boolean;
  error: ReportLoadError | null;
  reload: () => void;
};

type State = {
  /** Consulta do último pedido. */
  key: string | null;
  status: ReportResource['status'];
  report: Report | undefined;
  /** Consulta de `report`. */
  reportKey: string | null;
  error: ReportLoadError | null;
};

function toLoadError(error: unknown): ReportLoadError {
  if (error instanceof ApiError) return { status: error.status, message: error.message, field: error.field };
  return { status: 0, message: errorMessage(error), field: null };
}

/** `query` nulo não carrega nada (por exemplo, filtros inválidos na URL). */
export function useReport(query: Record<string, QueryValue> | null): ReportResource {
  // A consulta vira texto para o efeito só rodar quando o conteúdo muda, e não a cada renderização.
  const key = query === null ? null : JSON.stringify(query);
  const [state, setState] = useState<State>({ key: null, status: 'idle', report: undefined, reportKey: null, error: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (key === null) {
      setState((s) => ({ ...s, key, status: 'idle', error: null }));
      return undefined;
    }
    const controller = new AbortController();
    setState((s) => ({ ...s, key, status: 'loading', error: null }));
    api.get<Report>('/api/reports', { query: JSON.parse(key) as Record<string, QueryValue>, signal: controller.signal }).then(
      (report) => {
        if (!controller.signal.aborted) setState({ key, status: 'ready', report, reportKey: key, error: null });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setState((s) => ({ ...s, key, status: 'error', error: toLoadError(error) }));
      },
    );
    return () => controller.abort();
  }, [key, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  // Entre a troca da consulta e o efeito, a tela já é de "carregando".
  const status: ReportResource['status'] = key === null ? 'idle' : state.key !== key ? 'loading' : state.status;
  return {
    status,
    report: state.report,
    stale: state.report !== undefined && state.reportKey !== key,
    error: status === 'error' ? state.error : null,
    reload,
  };
}
