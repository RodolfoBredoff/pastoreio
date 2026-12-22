import { describe, expect, it } from 'vitest';
import {
  cachedToken,
  connectionConfig,
  dsqlTargetFromEnv,
  iamTokenSigner,
  TOKEN_RENEW_AFTER_MS,
  type DsqlTarget,
} from './dsql';

const target: DsqlTarget = { endpoint: 'abcdefghijklmnopqrstuvwxyz.dsql.us-east-1.on.aws', region: 'us-east-1' };
// Credenciais inventadas: a assinatura SigV4 é local e não chama a AWS
const credentials = { accessKeyId: 'TESTACCESSKEY', secretAccessKey: 'test-secret-not-real' };

describe('dsqlTargetFromEnv', () => {
  it('tira a região do endpoint e ignora espaços', () => {
    expect(dsqlTargetFromEnv({ DSQL_ENDPOINT: ` ${target.endpoint} `, AWS_REGION: 'sa-east-1' })).toEqual(target);
  });

  it('recusa endpoint ausente ou fora do formato do DSQL', () => {
    expect(() => dsqlTargetFromEnv({})).toThrow(/DSQL_ENDPOINT/);
    expect(() => dsqlTargetFromEnv({ DSQL_ENDPOINT: 'db.example.com' })).toThrow(/DSQL_ENDPOINT/);
  });
});

describe('iamTokenSigner', () => {
  it('assina DbConnect para app_user e DbConnectAdmin para admin, com validade de 15 min', async () => {
    const app = new URL(`https://${await iamTokenSigner(target, 'app_user', credentials)()}`);
    const admin = new URL(`https://${await iamTokenSigner(target, 'admin', credentials)()}`);
    expect(app.host).toBe(target.endpoint);
    expect(app.searchParams.get('Action')).toBe('DbConnect');
    expect(admin.searchParams.get('Action')).toBe('DbConnectAdmin');
    expect(app.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(app.searchParams.get('X-Amz-Credential')).toContain('/us-east-1/dsql/aws4_request');
  });
});

describe('cachedToken', () => {
  it('reaproveita o token por 10 min e assina outro depois', async () => {
    let clock = 0;
    let signed = 0;
    const token = cachedToken(async () => `token-${++signed}`, { now: () => clock });
    expect(await token()).toBe('token-1');
    clock = TOKEN_RENEW_AFTER_MS - 1;
    expect(await token()).toBe('token-1');
    clock = TOKEN_RENEW_AFTER_MS;
    expect(await token()).toBe('token-2');
    expect(signed).toBe(2);
  });

  it('chamadas simultâneas esperam a mesma assinatura', async () => {
    let signed = 0;
    const token = cachedToken(async () => `token-${++signed}`, { now: () => 0 });
    expect(await Promise.all([token(), token(), token()])).toEqual(['token-1', 'token-1', 'token-1']);
    expect(signed).toBe(1);
  });

  it('não guarda uma assinatura que falhou', async () => {
    let calls = 0;
    const token = cachedToken(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error('sem credenciais');
        return 'token-ok';
      },
      { now: () => 0 },
    );
    await expect(token()).rejects.toThrow('sem credenciais');
    expect(await token()).toBe('token-ok');
  });
});

describe('connectionConfig', () => {
  it('usa o papel pedido, o banco postgres e TLS com certificado verificado', () => {
    const password = async () => 'x';
    expect(connectionConfig(target, 'app_user', password, 'visitantes-api')).toEqual({
      host: target.endpoint,
      port: 5432,
      database: 'postgres',
      user: 'app_user',
      password,
      ssl: { rejectUnauthorized: true },
      application_name: 'visitantes-api',
    });
  });
});
