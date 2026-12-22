// Layout das páginas públicas (login, convite, esqueci a senha, redefinir senha): cartão centralizado.
import { Suspense, type ReactNode } from 'react';
import { Outlet, useLocation } from 'react-router';
import { Brand } from '../brand';
import { ErrorBoundary } from '../error-boundary';
import { PageLoading } from '../page-loading';

export function AuthLayout({ children }: { children?: ReactNode }) {
  const location = useLocation();
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-muted/40 px-4 py-8">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex justify-center">
          <Brand />
        </div>
        <main className="rounded-xl border bg-card p-6 text-card-foreground shadow-sm">
          <ErrorBoundary key={location.pathname}>
            <Suspense fallback={<PageLoading />}>{children ?? <Outlet />}</Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
