import { redirect } from 'next/navigation';
import { getCoordinatorSession } from '@/lib/auth/coordinator-session';
import { VisitorBoard } from '@/components/visitantes/visitor-board';

export default async function CoordinatorVisitantesPage() {
  const coordinator = await getCoordinatorSession();
  if (!coordinator) redirect('/login');

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold">Visitantes</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Workflows de integração da organização. Crie as etapas e acompanhe os visitantes de todos os grupos.
        </p>
      </div>
      <VisitorBoard canConfigure canDeleteCards />
    </div>
  );
}
