// Mostrada no lugar de uma página só do Gestor quando quem abre é um Acolhedor (Req. 9.10).
// A URL não muda: o usuário vê por que não pode usar a página e o caminho de volta ao quadro.
import { Link } from 'react-router';
import { IconAlert } from '../components/icons';
import { buttonClass } from '../components/ui/button';

export default function SemPermissao() {
  return (
    <div className="mx-auto mt-10 max-w-md rounded-lg border p-6 text-center">
      <title>Sem permissão · Visitantes</title>
      <IconAlert className="mx-auto size-8 text-accent" />
      <h1 className="mt-3 text-xl font-semibold">Sem permissão</h1>
      <p className="mt-1 text-sm text-muted-foreground">Esta página é só para o Gestor de acolhimento.</p>
      <Link to="/" className={buttonClass({ variant: 'outline', className: 'mt-4' })}>
        Voltar ao quadro
      </Link>
    </div>
  );
}
