import { NextResponse } from 'next/server';
import { withVisitorActor, readJson } from '@/lib/visitor-workflow-api';
import { addStage } from '@/lib/visitor-workflow';

/** POST — cria etapa (coordenador) */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withVisitorActor(async (actor) => {
    const body = await readJson(request);
    const stage = await addStage(actor, id, {
      name: body.name,
      color: body.color,
      expected_days: body.expected_days,
      kind: body.kind,
    });
    return NextResponse.json(stage, { status: 201 });
  });
}
