import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/session';
import { queryOne } from '@/lib/db/postgres';
import { VisitorWorkflowError, type VisitorActor } from '@/lib/visitor-workflow';

/** Usuário logado como ator do módulo Visitantes (null se não autenticado/sem perfil). */
export async function getVisitorActor(): Promise<VisitorActor | null> {
  let userId: string;
  try {
    userId = (await requireAuth()).id;
  } catch {
    return null;
  }
  const leader = await queryOne<{ id: string; organization_id: string; role: string; group_id: string | null }>(
    `SELECT id, organization_id, role, group_id FROM leaders WHERE id = $1`,
    [userId]
  );
  if (!leader) return null;
  return {
    leaderId: leader.id,
    organizationId: leader.organization_id,
    role: leader.role,
    groupId: leader.group_id,
  };
}

/** Executa o handler com o ator autenticado e converte erros de regra em respostas HTTP. */
export async function withVisitorActor(
  handler: (actor: VisitorActor) => Promise<NextResponse>
): Promise<NextResponse> {
  try {
    const actor = await getVisitorActor();
    if (!actor) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
    return await handler(actor);
  } catch (error) {
    if (error instanceof VisitorWorkflowError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Erro no módulo Visitantes:', error);
    return NextResponse.json({ error: 'Erro interno do servidor' }, { status: 500 });
  }
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
