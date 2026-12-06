import { NextResponse } from 'next/server';
import { withVisitorActor, readJson } from '@/lib/visitor-workflow-api';
import { reorderStages } from '@/lib/visitor-workflow';

/** PUT — reordena etapas. Body: { stage_ids: string[] } */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withVisitorActor(async (actor) => {
    const body = await readJson(request);
    await reorderStages(actor, id, body.stage_ids);
    return NextResponse.json({ ok: true });
  });
}
