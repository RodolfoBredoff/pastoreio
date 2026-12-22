// Segredos da Lambda no SSM Parameter Store (Req. 16.7): o valor do cabeçalho X-Origin-Verify e o
// pepper do hash das sessões. As variáveis de ambiente só trazem os nomes dos parâmetros
// (ORIGIN_VERIFY_SECRET_PARAM e SESSION_PEPPER_PARAM, em visitantes/infra/api.tf).
//
// Cache: os valores são lidos na primeira requisição do ambiente e guardados por 5 min
// (`SECRETS_TTL_MS`). Depois disso a próxima requisição lê de novo, e uma troca de segredo
// (`terraform apply -replace=random_password.origin_verify`, ou nova versão do pepper) passa a valer
// em até 5 min, sem reiniciar a Lambda. Se a nova leitura falhar e já houver um valor, ele continua
// em uso e outra tentativa é feita 30 s depois (`SECRETS_RETRY_MS`); sem valor nenhum, o erro sobe e
// a requisição recebe 500. Requisições simultâneas dividem a mesma leitura.
//
// A role da Lambda só tem `ssm:GetParameter` (um parâmetro por chamada, não GetParameters), então
// são duas chamadas em paralelo, com WithDecryption (SecureString).
//
// Testes: `setSecrets(valores)` fixa os valores e o SSM não é chamado; `setSecrets(null)` volta ao SSM.
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

export type Secrets = { originVerify: string; sessionPepper: string };

export const SECRETS_TTL_MS = 5 * 60_000;
export const SECRETS_RETRY_MS = 30_000;

export type SecretStoreOptions = {
  load: () => Promise<Secrets>;
  now?: () => number;
  ttlMs?: number;
  retryMs?: number;
  /** Chamado quando a renovação falha e o valor anterior continua em uso. */
  onStaleError?: (error: unknown) => void;
};

export type SecretStore = {
  get(): Promise<Secrets>;
  /** Valores fixos (testes). `null` volta a ler com `load`, sem cache. */
  set(secrets: Secrets | null): void;
};

/** Cache com prazo em volta de `load`. */
export function createSecretStore(options: SecretStoreOptions): SecretStore {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? SECRETS_TTL_MS;
  const retryMs = options.retryMs ?? SECRETS_RETRY_MS;
  let override: Secrets | null = null;
  let cached: Secrets | null = null;
  let expiresAt = 0;
  let inflight: Promise<Secrets> | null = null;

  const refresh = (): Promise<Secrets> => {
    inflight ??= (async () => {
      try {
        const value = await options.load();
        cached = value;
        expiresAt = now() + ttlMs;
        return value;
      } catch (error) {
        if (cached === null) throw error;
        options.onStaleError?.(error);
        expiresAt = now() + retryMs;
        return cached;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };

  return {
    async get() {
      if (override !== null) return override;
      if (cached !== null && now() < expiresAt) return cached;
      return refresh();
    },
    set(secrets) {
      override = secrets === null ? null : { ...secrets };
      cached = null;
      expiresAt = 0;
    },
  };
}

/** Nomes dos parâmetros a partir das variáveis da Lambda. */
export function secretParamNames(env: NodeJS.ProcessEnv = process.env): { originVerify: string; sessionPepper: string } {
  const originVerify = env['ORIGIN_VERIFY_SECRET_PARAM']?.trim() ?? '';
  const sessionPepper = env['SESSION_PEPPER_PARAM']?.trim() ?? '';
  if (originVerify === '' || sessionPepper === '') {
    throw new Error('Defina ORIGIN_VERIFY_SECRET_PARAM e SESSION_PEPPER_PARAM com os nomes dos parâmetros do SSM.');
  }
  return { originVerify, sessionPepper };
}

let ssm: SSMClient | undefined;

/** Lê os dois parâmetros SecureString do SSM. A região vem de AWS_REGION (na Lambda, a da função). */
export async function loadSecretsFromSsm(env: NodeJS.ProcessEnv = process.env): Promise<Secrets> {
  const names = secretParamNames(env);
  ssm ??= new SSMClient({});
  const client = ssm;
  const read = async (name: string): Promise<string> => {
    const { Parameter } = await client.send(new GetParameterCommand({ Name: name, WithDecryption: true }));
    const value = Parameter?.Value;
    if (typeof value !== 'string' || value.length === 0) throw new Error(`SSM: o parâmetro ${name} está vazio`);
    return value;
  };
  const [originVerify, sessionPepper] = await Promise.all([read(names.originVerify), read(names.sessionPepper)]);
  return { originVerify, sessionPepper };
}

const store = createSecretStore({
  load: () => loadSecretsFromSsm(),
  onStaleError: (error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ level: 'warn', msg: 'secrets: renovação falhou; usando o valor anterior', error: message }));
  },
});

/** Segredos atuais (cache de 5 min por ambiente da Lambda). */
export function getSecrets(): Promise<Secrets> {
  return store.get();
}

/** Fixa os segredos (testes). `null` volta a ler do SSM. */
export function setSecrets(secrets: Secrets | null): void {
  store.set(secrets);
}
