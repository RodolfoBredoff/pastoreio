// Layout das páginas autenticadas (Req. 1.6), no desenho do layout do Pastoreio:
// - a partir de 1024 px (`lg`): menu lateral fixo com a marca, a Organização, os itens e o usuário;
// - abaixo de 1024 px: barra superior com a marca e o botão Sair, e menu inferior fixo com os itens.
// A troca é só por CSS (`hidden lg:flex` e `lg:hidden`), sem JavaScript medindo a tela.
// Nada aqui tem largura mínima maior que 360 px; o conteúdo usa `min-w-0` para que tabelas e o quadro
// rolem dentro do próprio contêiner, sem rolagem horizontal na página.
import { Suspense, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { errorMessage } from '../../api-client';
import { useAuth } from '../../auth-context';
import { cn } from '../../lib/cn';
import { Brand } from '../brand';
import { ErrorBoundary } from '../error-boundary';
import { IconLogout } from '../icons';
import { PageLoading } from '../page-loading';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { navItemsFor, ROLE_LABELS } from './nav-items';

/** Classes que fazem a troca entre os menus em 1024 px (exportadas para o teste). */
export const LAYOUT_CLASSES = {
  sidebar: 'hidden lg:flex',
  mobileHeader: 'lg:hidden',
  bottomNav: 'lg:hidden',
  /** Espaço para o menu inferior no celular. */
  content: 'pb-24 lg:pb-8',
} as const;

export function AppLayout({ children }: { children?: ReactNode }) {
  const { user, organization, role, logout } = useAuth();
  const location = useLocation();
  const [leaving, setLeaving] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  if (user === null || role === null) return null;
  const items = navItemsFor(role);

  const onLogout = async () => {
    setLeaving(true);
    setLogoutError(null);
    try {
      await logout();
    } catch (e) {
      setLogoutError(errorMessage(e));
      setLeaving(false);
    }
  };

  return (
    <div className="min-h-dvh bg-background text-foreground lg:flex">
      <aside
        className={cn(
          LAYOUT_CLASSES.sidebar,
          'sticky top-0 h-dvh w-64 shrink-0 flex-col border-r bg-background',
        )}
      >
        <div className="border-b p-5">
          <Brand />
          <p className="mt-2 truncate pl-1 text-xs text-muted-foreground">{organization?.name}</p>
        </div>
        <nav aria-label="Menu principal" className="flex-1 overflow-y-auto p-4">
          <ul className="space-y-1">
            {items.map(({ to, label, icon: Icon }) => (
              <li key={to}>
                <NavLink
                  to={to}
                  end={to === '/'}
                  className={({ isActive }) =>
                    cn(
                      'flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      isActive ? 'bg-secondary text-primary' : 'hover:bg-accent hover:text-accent-foreground',
                    )
                  }
                >
                  <Icon className="size-4 shrink-0" />
                  {label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="space-y-2 border-t p-4">
          <p className="truncate text-sm text-muted-foreground" title={user.email}>
            {user.name}
          </p>
          <Badge variant="secondary">{ROLE_LABELS[role]}</Badge>
          <Button variant="outline" className="w-full" onClick={() => void onLogout()} isLoading={leaving}>
            {leaving ? null : <IconLogout />}
            Sair
          </Button>
        </div>
      </aside>

      <header
        className={cn(
          LAYOUT_CLASSES.mobileHeader,
          'sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/70',
        )}
      >
        <div className="flex h-14 items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-3">
            <Brand className="shrink-0" />
            <span className="truncate text-xs text-muted-foreground">{organization?.name}</span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Sair"
            title={`Sair (${user.name})`}
            onClick={() => void onLogout()}
            isLoading={leaving}
          >
            {leaving ? null : <IconLogout className="size-5" />}
          </Button>
        </div>
      </header>

      <main className="min-w-0 flex-1">
        <div
          className={cn(
            'mx-auto w-full max-w-7xl px-4 py-4 sm:px-6 sm:py-6 lg:px-8 lg:py-8',
            LAYOUT_CLASSES.content,
          )}
        >
          {logoutError === null ? null : (
            <p
              role="alert"
              className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {logoutError}
            </p>
          )}
          <ErrorBoundary key={location.pathname}>
            <Suspense fallback={<PageLoading />}>{children ?? <Outlet />}</Suspense>
          </ErrorBoundary>
        </div>
      </main>

      <nav
        aria-label="Menu inferior"
        className={cn(
          LAYOUT_CLASSES.bottomNav,
          'fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/70',
        )}
      >
        <ul className="flex min-h-14 items-stretch px-1 py-1">
          {items.map(({ to, label, shortLabel, icon: Icon }) => (
            <li key={to} className="flex min-w-0 flex-1">
              <NavLink
                to={to}
                end={to === '/'}
                aria-label={label}
                className={({ isActive }) =>
                  cn(
                    'flex min-w-0 flex-1 flex-col items-center justify-center rounded-lg px-1 py-1.5 transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    isActive ? 'text-primary' : 'text-muted-foreground hover:bg-accent hover:text-primary',
                  )
                }
              >
                <Icon className="size-6 shrink-0" />
                <span className="mt-0.5 max-w-full truncate text-[11px] font-medium">{shortLabel}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
