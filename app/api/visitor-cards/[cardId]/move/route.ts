import { NextResponse } from 'next/server';
import { withVisitorActor, readJson } from '@/lib/visitor-workflow-api';
import { moveCard } from '@/lib/visitor-workflow';

/** POST — move o card para outra etapa. Body: { stage_id } */
export async function POST(request: Request, { params }: { params: Promise<{ cardId: string }> }) {
  const { cardId } = await params;
  return withVisitorActor(async (actor) => {
    const body = await readJson(request);
    return NextResponse.json(await moveCard(actor, cardId, body.stage_id));
  });
}
