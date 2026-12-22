import { cn } from '../lib/cn';
import { IconSpinner } from './icons';

/** Indicador de carregamento. `fullScreen` ocupa a tela toda (carga inicial da sessão). */
export function PageLoading({ fullScreen = false }: { fullScreen?: boolean }) {
  return (
    <div
      role="status"
      className={cn(
        'flex items-center justify-center gap-2 text-sm text-muted-foreground',
        fullScreen ? 'min-h-dvh' : 'py-16',
      )}
    >
      <IconSpinner className="size-5 animate-spin" />
      Carregando…
    </div>
  );
}
