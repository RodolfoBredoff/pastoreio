// Guardas de rota por sessão e por perfil.
// A regra de verdade é da API; estas guardas só evitam mostrar ao usuário o que ele não pode usar (Req. 9.10).
import { useState, type ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import type { Role } from '@visitantes/shared/policy';
import { loginUrl } from '../auth-paths';
import { useAuth } from '../auth-context';
import SemPermissao from '../pages/sem-permissao';
import { Brand } from './brand';
import { IconAlert } from './icons';
import { PageLoading } from './page-loading';
import { Button } from './ui/button';

/**
 * Só renderiza os filhos com sessão válida. Sem sessão, vai para `/login?voltar=<rota atual>`
 * (ou `/login` depois de sair). Em erro ao carregar a sessão, mostra a mensagem e "Tentar de novo".
 */
export function RequireAuth({ children }: { children?: ReactNode }) {
  const auth = useAuth();
  const location = useLocation();
  if (auth.status === 'loading') return <PageLoading fullScreen />;
  if (auth.status === 'unauthenticated') {
    const to = auth.loggedOut ? '/login' : loginUrl(`${location.pathname}${location.search}`);
    return <Navigate to={to} replace />;
  }
  if (auth.status === 'error') return <SessionError message={auth.error?.message ?? ''} onRetry={auth.refresh} />;
  return children ?? <Outlet />;
}

/** Páginas de um perfil só. Para os outros perfis, mostra "Sem permissão" no lugar da página. */
export function RequireRole({ role, children }: { role: Role; children?: ReactNode }) {
  const auth = useAuth();
  if (auth.role !== role) return <SemPermissao />;
  return children ?? <Outlet />;
}

function SessionError({ message, onRetry }: { message: string; onRetry: () => Promise<void> }) {
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    await onRetry();
    setRetrying(false);
  };
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-muted/40 px-4 py-8">
      <Brand />
      <div role="alert" className="w-full max-w-sm rounded-xl border bg-card p-6 text-center shadow-sm">
        <IconAlert className="mx-auto size-8 text-destructive" />
        <h1 className="mt-3 font-semibold">Não foi possível abrir o portal</h1>
        <p className="mt-1 text-sm text-muted-foreground">{message}</p>
        <Button className="mt-4" onClick={() => void retry()} isLoading={retrying}>
          Tentar de novo
        </Button>
      </div>
    </div>
  );
}
