// Guarda de origem (Req. 1.5, Property 1): primeiro passo do pipeline, antes de rota, sessão e banco.
//
// O CloudFront acrescenta o cabeçalho `X-Origin-Verify` com o segredo do SSM em toda chamada a
// `/api/*` (e troca o valor se o navegador mandar um). Uma chamada direta ao endpoint do API Gateway
// não tem o segredo e recebe 403. Nos métodos que alteram dados, o `Origin` também precisa ser
// exatamente o do portal: com o cookie SameSite=Strict e o `Content-Type: application/json`
// obrigatório, isso fecha o CSRF.
import { createHash, timingSafeEqual } from 'node:crypto';
import { isStateChangingMethod, type Headers } from '../http.ts';

/** Origem do portal em produção. `ALLOWED_ORIGIN` (visitantes/infra/api.tf) tem o mesmo valor. */
export const DEFAULT_ALLOWED_ORIGIN = 'https://visitantes.skillia.click';

export const ORIGIN_VERIFY_HEADER = 'x-origin-verify';

export type OriginGuardConfig = {
  /** Valor de `/visitantes/origin-verify-secret`. Vazio recusa tudo. */
  secret: string;
  /** Origem aceita nos métodos que alteram dados, por exemplo `https://visitantes.skillia.click`. */
  allowedOrigin: string;
};

/** `ALLOWED_ORIGIN` da Lambda, ou a origem de produção se a variável estiver vazia. */
export function allowedOriginFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const value = env['ALLOWED_ORIGIN']?.trim();
  return value ? value : DEFAULT_ALLOWED_ORIGIN;
}

/**
 * `true` se a requisição pode seguir:
 * - `X-Origin-Verify` igual ao segredo (comparação em tempo constante); e
 * - nos métodos que alteram dados (tudo fora de GET, HEAD e OPTIONS), `Origin` igual a `allowedOrigin`,
 *   caractere por caractere (sem barra final, sem diferença de maiúsculas aceita).
 *
 * `headers` deve vir de `normalizeHeaders`: nomes em minúsculas e cabeçalhos repetidos juntados com
 * ", ". Por isso um cabeçalho repetido nunca é igual ao segredo nem à origem.
 */
export function originGuard(request: { method: string; headers: Headers }, config: OriginGuardConfig): boolean {
  if (config.secret.length === 0) return false;
  const provided = request.headers[ORIGIN_VERIFY_HEADER];
  if (provided === undefined || !constantTimeEqual(provided, config.secret)) return false;
  if (!isStateChangingMethod(request.method)) return true;
  return config.allowedOrigin.length > 0 && request.headers['origin'] === config.allowedOrigin;
}

/**
 * Compara em tempo constante. Os dois lados passam por SHA-256 antes, para que o tamanho do valor
 * enviado não mude o tempo da comparação (`timingSafeEqual` exige buffers do mesmo tamanho).
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}
