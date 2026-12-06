import { NextResponse } from 'next/server';
import { withVisitorActor, readJson } from '@/lib/visitor-workflow-api';
import { createCard } from '@/lib/visitor-workflow';

/** POST — registra um visitante no workflow */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withVisitorActor(async (actor) => {
    const body = await readJson(request);
    const card = await createCard(actor, id, {
      full_name: body.full_name,
      phone: body.phone,
      first_visit_date: body.first_visit_date,
      invited_by: body.invited_by,
      notes: body.notes,
      group_id: body.group_id,
      stage_id: body.stage_id,
    });
    return NextResponse.json(card, { status: 201 });
  });
}
