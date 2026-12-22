// Valores fixos dos testes de integração. test/call.ts entrega `TEST_SECRETS` a `setSecrets`, e
// test/factories.ts usa o mesmo pepper ao gravar sessões.
import type { Secrets } from '../secrets.ts';

export const TEST_SECRETS: Readonly<Secrets> = {
  originVerify: 'teste-x-origin-verify',
  sessionPepper: 'teste-session-pepper',
};
