// `GET /api/health` (pública): responde `{ok: true}` sem tocar no banco. Usada pelo smoke test do CI
// (pelo CloudFront, que manda o X-Origin-Verify) e para confirmar que a Lambda está no ar.
import { json } from '../http.ts';
import type { RouteHandler } from '../router.ts';

export const health: RouteHandler = async () => json(200, { ok: true });
