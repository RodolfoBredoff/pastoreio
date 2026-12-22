// Sessão do usuário no portal.
//
// Ao montar, carrega `GET /api/me`. Estados:
// - `loading`: primeira carga em andamento;
// - `authenticated`: `user`, `role` e `organization` preenchidos;
// - `unauthenticated`: a API respondeu 401 (as guardas de rota levam a `/login?voltar=`) ou o usuário
//   saiu (`loggedOut`, e a guarda leva a `/login` sem `voltar`);
// - `error`: outra falha (rede, 5xx, 501 enquanto a rota não existe), com a mensagem em `error`.
//
// Também registra no api-client o handler de 401: qualquer chamada com sessão expirada põe o estado em
// `unauthenticated`, e a guarda de rota redireciona sem recarregar a página.
// Menus e botões dependem de `role` (Req. 9.10), mas quem decide de verdade é a API.
//
// Formato esperado de `GET /api/me` (a rota é da tarefa 8.3):
//   { "user": { "id", "name", "email", "role": "gestor" | "acolhedor" }, "organization": { "id", "name" } }
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { Role } from '@visitantes/shared/policy';
import { api, ApiError, MESSAGES, setUnauthorizedHandler } from './api-client';

export type MeUser = { id: string; name: string; email: string; role: Role };
export type MeOrganization = { id: string; name: string };
export type Me = { user: MeUser; organization: MeOrganization };

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'error';

type AuthState =
  | { status: 'loading' }
  | { status: 'authenticated'; me: Me }
  | { status: 'unauthenticated'; loggedOut: boolean }
  | { status: 'error'; error: ApiError };

export type AuthContextValue = {
  status: AuthStatus;
  user: MeUser | null;
  organization: MeOrganization | null;
  role: Role | null;
  /** Preenchido só no estado `error`. */
  error: ApiError | null;
  /** `true` depois de `logout()`: a guarda manda para `/login` sem `voltar`. */
  loggedOut: boolean;
  /** Recarrega `GET /api/me` (por exemplo, depois do login ou para tentar de novo após um erro). */
  refresh: () => Promise<void>;
  /** `POST /api/auth/logout` e volta para `/login`. Rejeita com `ApiError` se a API não encerrar a sessão. */
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

const ROLES: readonly Role[] = ['gestor', 'acolhedor'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** Confere o corpo de `GET /api/me`. Formato diferente vira `ApiError` em vez de quebrar a tela. */
export function parseMe(data: unknown): Me {
  if (isRecord(data) && isRecord(data['user']) && isRecord(data['organization'])) {
    const { id, name, email, role } = data['user'];
    const org = data['organization'];
    if (
      isText(id) &&
      isText(name) &&
      typeof email === 'string' &&
      ROLES.includes(role as Role) &&
      isText(org['id']) &&
      typeof org['name'] === 'string'
    ) {
      return {
        user: { id, name, email, role: role as Role },
        organization: { id: org['id'], name: org['name'] },
      };
    }
  }
  throw new ApiError(200, MESSAGES.invalidResponse);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const navigate = useNavigate();
  // Só a resposta do pedido mais recente vale (StrictMode monta duas vezes; refresh pode se sobrepor).
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const me = parseMe(await api.get<unknown>('/api/me'));
      if (current === generation.current) setState({ status: 'authenticated', me });
    } catch (e) {
      if (current !== generation.current) return;
      if (e instanceof ApiError && e.status === 401) {
        setState({ status: 'unauthenticated', loggedOut: false });
      } else {
        setState({ status: 'error', error: e instanceof ApiError ? e : new ApiError(0, MESSAGES.generic) });
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(
    () =>
      setUnauthorizedHandler(() => {
        generation.current++;
        setState({ status: 'unauthenticated', loggedOut: false });
      }),
    [],
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout', undefined, { redirectOn401: false });
    } catch (e) {
      // 401: a sessão já tinha acabado, que é o resultado esperado.
      if (!(e instanceof ApiError && e.status === 401)) throw e;
    }
    generation.current++;
    setState({ status: 'unauthenticated', loggedOut: true });
    navigate('/login', { replace: true });
  }, [navigate]);

  const value = useMemo<AuthContextValue>(() => {
    const me = state.status === 'authenticated' ? state.me : null;
    return {
      status: state.status,
      user: me?.user ?? null,
      organization: me?.organization ?? null,
      role: me?.user.role ?? null,
      error: state.status === 'error' ? state.error : null,
      loggedOut: state.status === 'unauthenticated' && state.loggedOut,
      refresh,
      logout,
    };
  }, [state, refresh, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (value === null) throw new Error('useAuth precisa estar dentro de <AuthProvider>');
  return value;
}
