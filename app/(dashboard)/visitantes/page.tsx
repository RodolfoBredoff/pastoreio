import { getCurrentLeader } from '@/lib/db/queries';
import { VisitorBoard } from '@/components/visitantes/visitor-board';

export default async function VisitantesPage() {
  const leader = await getCurrentLeader();

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold">Visitantes</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Registre a primeira visita e acompanhe cada pessoa pelas etapas de integração.
        </p>
      </div>
      {leader?.group_id ? (
        <VisitorBoard canConfigure={false} canDeleteCards={leader.role !== 'secretary'} />
      ) : (
        <p className="text-muted-foreground">Nenhum grupo vinculado. Entre em contato com o administrador.</p>
      )}
    </div>
  );
}
