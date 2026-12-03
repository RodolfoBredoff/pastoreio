import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { getActivitySnapshot } from '@/lib/activity-tracker';

export const dynamic = 'force-dynamic';

/**
 * GET /api/internal/idle
 * Quanto tempo se passou sem requisição de usuário. Usado pelo verificador de ociosidade
 * (scripts/pastoreio-idle-check.sh, timer systemd) para desligar a EC2.
 *
 * Protegido por Authorization: Bearer <CRON_SECRET>. O CloudFront repassa qualquer caminho
 * para a EC2, então sem o segredo a rota responde 401 e não expõe nada.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) {
    return NextResponse.json({ error: 'Serviço não configurado' }, { status: 503 });
  }
  const token = request.headers.get('authorization')?.replace('Bearer ', '') ?? '';
  const a = Buffer.from(token);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return NextResponse.json(getActivitySnapshot(), { headers: { 'Cache-Control': 'no-store' } });
}
