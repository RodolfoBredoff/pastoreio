import { NextResponse } from 'next/server';
import { withVisitorActor, readJson } from '@/lib/visitor-workflow-api';
import { updateStage, deleteStage } from '@/lib/visitor-workflow';

type Ctx = { params: Promise<{ id: string; stageId: string }> };

/** PATCH — edita nome/cor/prazo/tipo da etapa (coordenador) */
export async function PATCH(request: Request, { params }: Ctx) {
  const { id, stageId } = await params;
  return withVisitorActor(async (actor) => {
    const body = await readJson(request);
    const stage = await updateStage(actor, id, stageId, {
      name: body.name,
      color: body.color,
      expected_days: body.expected_days,
      kind: body.kind,
    });
    return NextResponse.json(stage);
  });
}

/** DELETE ?move_to=<stageId> — exclui etapa; se houver cards, exige move_to */
export async function DELETE(request: Request, { params }: Ctx) {
  const { id, stageId } = await params;
  const moveTo = new URL(request.url).searchParams.get('move_to');
  return withVisitorActor(async (actor) => {
    await deleteStage(actor, id, stageId, moveTo);
    return NextResponse.json({ ok: true });
  });
}
