import { NextResponse } from 'next/server';
import { withVisitorActor, readJson } from '@/lib/visitor-workflow-api';
import { renameWorkflow, removeWorkflow } from '@/lib/visitor-workflow';

type Ctx = { params: Promise<{ id: string }> };

/** PATCH — renomeia o workflow (coordenador) */
export async function PATCH(request: Request, { params }: Ctx) {
  const { id } = await params;
  return withVisitorActor(async (actor) => {
    const body = await readJson(request);
    return NextResponse.json(await renameWorkflow(actor, id, body.name));
  });
}

/** DELETE — exclui (sem cards) ou arquiva (com cards) */
export async function DELETE(_request: Request, { params }: Ctx) {
  const { id } = await params;
  return withVisitorActor(async (actor) => NextResponse.json({ result: await removeWorkflow(actor, id) }));
}
