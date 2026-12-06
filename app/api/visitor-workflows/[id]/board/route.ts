import { NextResponse } from 'next/server';
import { withVisitorActor } from '@/lib/visitor-workflow-api';
import { getBoard } from '@/lib/visitor-workflow';

/** GET — etapas e cards visíveis para o usuário */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withVisitorActor(async (actor) => NextResponse.json(await getBoard(actor, id)));
}
