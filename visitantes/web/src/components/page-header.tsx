import type { ReactNode } from 'react';

/** Título da página (também vai para a aba do navegador) e descrição, como nas páginas da v1. */
export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <title>{`${title} · Visitantes`}</title>
      <div className="min-w-0">
        <h1 className="text-2xl font-bold sm:text-3xl">{title}</h1>
        {description === undefined ? null : <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions === undefined ? null : <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Caixa tracejada das páginas que ainda não têm conteúdo. */
export function EmConstrucao() {
  return (
    <div className="mt-6 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
      Esta página está em construção.
    </div>
  );
}
