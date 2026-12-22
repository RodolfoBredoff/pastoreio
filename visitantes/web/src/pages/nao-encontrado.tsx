// Caminho que não existe no portal. Fica fora das guardas: não depende da sessão.
import { Link } from 'react-router';
import { Brand } from '../components/brand';
import { buttonClass } from '../components/ui/button';

export default function NaoEncontrado() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-muted/40 px-4 py-8">
      <title>Página não encontrada · Visitantes</title>
      <Brand />
      <main className="w-full max-w-sm rounded-xl border bg-card p-6 text-center shadow-sm">
        <p className="text-sm font-semibold text-muted-foreground">Erro 404</p>
        <h1 className="mt-1 text-xl font-semibold">Página não encontrada</h1>
        <p className="mt-1 text-sm text-muted-foreground">O endereço pode estar errado ou a página foi removida.</p>
        <Link to="/" className={buttonClass({ className: 'mt-4' })}>
          Ir para o quadro
        </Link>
      </main>
    </div>
  );
}
