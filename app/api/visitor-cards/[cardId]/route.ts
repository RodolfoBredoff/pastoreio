import { NextResponse } from 'next/server';
import { withVisitorActor, readJson } from '@/lib/visitor-workflow-api';
import { getCardDetail, updateCard, deleteCard } from '@/lib/visitor-workflow';

type Ctx = { params: Promise<{ cardId: string }> };

/** GET — card + histórico */
export async function GET(_request: Request, { params }: Ctx) {
  const { cardId } = await params;
  return withVisitorActor(async (actor) => NextResponse.json(await getCardDetail(actor, cardId)));
}

/** PATCH — edita dados do visitante */
export async function PATCH(request: Request, { params }: Ctx) {
  const { cardId } = await params;
  return withVisitorActor(async (actor) => {
    const body = await readJson(request);
    return NextResponse.json(
      await updateCard(actor, cardId, {
        full_name: body.full_name,
        phone: body.phone,
        first_visit_date: body.first_visit_date,
        invited_by: body.invited_by,
        notes: body.notes,
        group_id: body.group_id,
      })
    );
  });
}

/** DELETE — remove o visitante do workflow (líder/coordenador) */
export async function DELETE(_request: Request, { params }: Ctx) {
  const { cardId } = await params;
  return withVisitorActor(async (actor) => {
    await deleteCard(actor, cardId);
    return NextResponse.json({ ok: true });
  });
}
