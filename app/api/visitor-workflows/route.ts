import { NextResponse } from 'next/server';
import { withVisitorActor, readJson } from '@/lib/visitor-workflow-api';
import { listWorkflows, createWorkflow } from '@/lib/visitor-workflow';

/** GET /api/visitor-workflows — workflows ativos da organização */
export async function GET() {
  return withVisitorActor(async (actor) => NextResponse.json(await listWorkflows(actor)));
}

/** POST /api/visitor-workflows — cria workflow (coordenador). Body: { name, useTemplate? } */
export async function POST(request: Request) {
  return withVisitorActor(async (actor) => {
    const body = await readJson(request);
    const workflow = await createWorkflow(actor, { name: body.name, useTemplate: body.useTemplate === true });
    return NextResponse.json(workflow, { status: 201 });
  });
}
