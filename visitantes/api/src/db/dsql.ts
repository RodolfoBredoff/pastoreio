// Peças comuns das conexões com o Aurora DSQL: endereço do cluster, token IAM e opções do pg.
// Usadas pela Lambda (db/client.ts, papel app_user) e pelas ferramentas do Operador
// (db/admin-connection.ts, papel admin).
import { DsqlSigner, type DsqlSignerConfig } from '@aws-sdk/dsql-signer';
import type pg from 'pg';

export type DsqlTarget = {
  /** Host do cluster: <identificador>.dsql.<região>.on.aws */
  endpoint: string;
  region: string;
};

/** `app_user` entra com `dsql:DbConnect` (Lambda); `admin` com `dsql:DbConnectAdmin` (migrations e CLIs). */
export type DsqlRole = 'app_user' | 'admin';

/** Devolve o token IAM usado como senha. O pg chama a cada conexão nova. */
export type TokenSource = () => Promise<string>;

/** Validade pedida ao assinar o token: 15 min, o padrão do DSQL. */
export const TOKEN_TTL_SECONDS = 900;
/** O token guardado é trocado 10 min depois de assinado, 5 min antes de expirar. */
export const TOKEN_RENEW_AFTER_MS = 10 * 60_000;

const ENDPOINT = /^[a-z0-9]+\.dsql\.([a-z0-9-]+)\.on\.aws$/;

/**
 * Lê o cluster de `DSQL_ENDPOINT`. Na Lambda, a variável vem de `visitantes/infra/api.tf`; nas
 * ferramentas, de `terraform output -raw dsql_endpoint`.
 *
 * A região sai do próprio endpoint, e não de `AWS_REGION`: o token tem de ser assinado na região do
 * cluster. Na Lambda as duas são iguais (o Terraform monta o endpoint com `var.aws_region`), mas uma
 * máquina local pode ter `AWS_REGION` apontando para outro lugar.
 */
export function dsqlTargetFromEnv(env: NodeJS.ProcessEnv = process.env): DsqlTarget {
  const endpoint = env['DSQL_ENDPOINT']?.trim() ?? '';
  const match = ENDPOINT.exec(endpoint);
  if (!match?.[1]) {
    throw new Error(
      'Defina DSQL_ENDPOINT com o host do cluster (terraform output -raw dsql_endpoint em visitantes/infra).',
    );
  }
  return { endpoint, region: match[1] };
}

/**
 * Assina tokens com o `DsqlSigner`. A assinatura é local (SigV4, sem chamada de rede); as credenciais
 * seguem a cadeia padrão da AWS (role da Lambda, `AWS_PROFILE`, OIDC no CI).
 */
export function iamTokenSigner(
  target: DsqlTarget,
  role: DsqlRole,
  credentials?: DsqlSignerConfig['credentials'],
): TokenSource {
  const signer = new DsqlSigner({
    hostname: target.endpoint,
    region: target.region,
    expiresIn: TOKEN_TTL_SECONDS,
    ...(credentials === undefined ? {} : { credentials }),
  });
  return role === 'admin' ? () => signer.getDbConnectAdminAuthToken() : () => signer.getDbConnectAuthToken();
}

/**
 * Reaproveita o token por `renewAfterMs` e só então assina outro. O DSQL confere o token apenas no
 * login, então a troca só importa para conexões novas; uma conexão aberta continua válida.
 * Chamadas simultâneas esperam a mesma assinatura, e uma assinatura que falhou não fica guardada.
 */
export function cachedToken(
  sign: TokenSource,
  options: { renewAfterMs?: number; now?: () => number } = {},
): TokenSource {
  const renewAfterMs = options.renewAfterMs ?? TOKEN_RENEW_AFTER_MS;
  const now = options.now ?? Date.now;
  let current: { token: Promise<string>; signedAt: number } | undefined;
  return () => {
    const t = now();
    if (current === undefined || t - current.signedAt >= renewAfterMs) {
      const entry = { token: sign(), signedAt: t };
      current = entry;
      entry.token.catch(() => {
        if (current === entry) current = undefined;
      });
    }
    return current.token;
  };
}

/** Opções do pg comuns aos dois papéis: porta 5432, banco `postgres` e TLS com certificado e host verificados. */
export function connectionConfig(
  target: DsqlTarget,
  role: DsqlRole,
  password: TokenSource,
  applicationName: string,
): pg.ClientConfig {
  return {
    host: target.endpoint,
    port: 5432,
    database: 'postgres',
    user: role,
    password,
    ssl: { rejectUnauthorized: true },
    application_name: applicationName,
  };
}
