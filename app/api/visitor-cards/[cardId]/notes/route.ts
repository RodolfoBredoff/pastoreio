import { NextResponse } from 'next/server';
import { withVisitorActor, readJson } from '@/lib/visitor-workflow-api';
import { addCardNote } from '@/lib/visitor-workflow';

/** POST — adiciona anotação ao histórico. Body: { note } */
export async function POST(request: Request, { params }: { params: Promise<{ cardId: string }> }) {
  const { cardId } = await params;
  return withVisitorActor(async (actor) => {
    const body = await readJson(request);
    await addCardNote(actor, cardId, body.note);
    return NextResponse.json({ ok: true }, { status: 201 });
  });
}
