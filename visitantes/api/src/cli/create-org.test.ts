// CLI create-org (Req. 2.1) contra o PGlite com as migrations reais. A conexão é a do superusuário
// (`admin` de test/db.ts), como o papel admin do DSQL; o SES é a caixa de teste (test/mail.ts).
// Nenhum teste chama a AWS: o teste do script roda sem DSQL_ENDPOINT.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { INVITE_TTL_MS } from '@visitantes/shared/auth/tokens';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashAuthToken } from '../auth/auth-tokens.ts';
import { call, useApi } from '../test/call.ts';
import { createOrg, createUser } from '../test/factories.ts';
import { linkToken, useMailbox } from '../test/mail.ts';
import {
  CliError,
  createOrganization,
  EXIT_FAILED,
  EXIT_INVITE_NOT_SENT,
  EXIT_OK,
  parseCliArgs,
  planOrganization,
  resendInvite,
  runCli,
  singleConnectionDb,
  type CliIo,
} from './create-org.ts';

const t = useApi();
const mailbox = useMailbox();

const MIN = 60_000;
const T0 = Date.parse('2026-12-22T15:00:00Z');
const PORTAL = 'https://visitantes.skillia.click';
const INPUT = { name: '  Igreja   da Paz ', gestorName: ' Ana  Souza', gestorEmail: ' Ana@Paz.org ' };

/** Conexão admin (superusuário do PGlite), como a do CLI no DSQL. */
const adminDb = () => singleConnectionDb(t().admin);

async function count(table: string): Promise<number> {
  const { rows } = await t().admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
  return rows[0]?.n ?? -1;
}

async function inviteTokens(userId: string) {
  const { rows } = await t().admin.query<{ token_hash: string; expires_at: Date; used_at: Date | null }>(
    "SELECT token_hash, expires_at, used_at FROM auth_tokens WHERE user_id = $1 AND kind = 'invite'",
    [userId],
  );
  return rows;
}

function lastInviteToken(): string {
  const token = linkToken(mailbox.messages.at(-1)?.text ?? '', '/convite');
  if (token === undefined) throw new Error('nenhum convite na caixa');
  return token;
}

describe('createOrganization', () => {
  it('cria a organização, o Gestor convidado sem senha e um convite, e envia o e-mail depois do COMMIT', async () => {
    const result = await createOrganization(adminDb(), INPUT, { now: T0, origin: PORTAL });

    expect(result.delivery).toEqual({ sent: true });
    expect(result.organization.name).toBe('Igreja da Paz');
    expect(result.inviteExpiresAt).toBe(T0 + INVITE_TTL_MS);

    const orgs = await t().admin.query<{ id: string; name: string }>('SELECT id, name FROM organizations');
    expect(orgs.rows).toEqual([{ id: result.organization.id, name: 'Igreja da Paz' }]);
    const users = await t().admin.query('SELECT * FROM users');
    expect(users.rows).toEqual([
      expect.objectContaining({
        id: result.gestor.id,
        organization_id: result.organization.id,
        name: 'Ana Souza',
        email: 'Ana@Paz.org',
        email_key: 'ana@paz.org',
        role: 'gestor',
        status: 'invited',
        password_hash: null,
      }),
    ]);

    expect(mailbox.messages).toHaveLength(1);
    const mail = mailbox.messages[0]!;
    expect(mail.to).toBe('Ana@Paz.org');
    expect(mail.text).toContain('Você recebeu um convite para usar o Visitantes na organização Igreja da Paz.');
    const token = lastInviteToken();
    expect(mail.text).toContain(`${PORTAL}/convite#t=${token}`);
    const tokens = await inviteTokens(result.gestor.id);
    expect(tokens).toEqual([{ token_hash: hashAuthToken(token), expires_at: new Date(T0 + INVITE_TTL_MS), used_at: null }]);

    // O Gestor criado pelo CLI aceita o convite pela API (como app_user) e entra.
    const accepted = await call('POST', '/api/auth/accept-invite', {
      body: { token, password: 'senha-do-gestor-1' },
      deps: { now: () => T0 + MIN },
    });
    expect(accepted.status).toBe(200);
    const status = await t().admin.query<{ status: string }>('SELECT status FROM users WHERE id = $1', [result.gestor.id]);
    expect(status.rows[0]?.status).toBe('active');
  });

  it('recusa e-mail já cadastrado em qualquer organização, sem diferença de maiúsculas, e não grava nada', async () => {
    const other = await createOrg(t().admin, { name: 'Outra Igreja' });
    await createUser(t().admin, { org: other, email: 'ana@paz.org', status: 'invited' });

    const refused = createOrganization(adminDb(), INPUT, { now: T0 });
    await expect(refused).rejects.toBeInstanceOf(CliError);
    await expect(refused).rejects.toThrow(
      /^Já existe um usuário com o e-mail Ana@Paz\.org \(organização "Outra Igreja", situação convidado\)\. Nada foi criado\.\nPara reenviar o convite: npm run org:create .* --resend-invite --gestor-email ana@paz\.org$/,
    );
    expect([await count('organizations'), await count('users'), await count('auth_tokens')]).toEqual([1, 1, 0]);
    expect(mailbox.messages).toHaveLength(0);
  });

  it('com falha no e-mail, mantém a organização, o Gestor e o convite e devolve a falha', async () => {
    mailbox.failWith(new Error('SES fora do ar'));
    const result = await createOrganization(adminDb(), INPUT, { now: T0 });

    expect(result.delivery).toMatchObject({ sent: false, error: { name: 'MailSendError' } });
    expect([await count('organizations'), await count('users')]).toEqual([1, 1]);
    expect(await inviteTokens(result.gestor.id)).toHaveLength(1);
  });

  it('cria outra organização com o mesmo nome e avisa', async () => {
    const first = await createOrganization(adminDb(), INPUT, { now: T0 });
    const second = await createOrganization(adminDb(), { ...INPUT, name: 'IGREJA DA PAZ', gestorEmail: 'b@paz.org' }, { now: T0 });
    expect(first.sameName).toEqual([]);
    expect(second.sameName).toEqual([{ id: first.organization.id, name: 'Igreja da Paz' }]);
    expect(await count('organizations')).toBe(2);
  });

  it('dry-run (planOrganization) não grava nada e acusa o e-mail já cadastrado', async () => {
    const plan = await planOrganization(adminDb(), INPUT);
    expect(plan.input).toEqual({ name: 'Igreja da Paz', gestorName: 'Ana Souza', gestorEmail: 'Ana@Paz.org', gestorEmailKey: 'ana@paz.org' });
    expect([await count('organizations'), await count('users'), await count('auth_tokens')]).toEqual([0, 0, 0]);

    await createOrganization(adminDb(), INPUT, { now: T0 });
    await expect(planOrganization(adminDb(), INPUT)).rejects.toThrow(/Já existe um usuário com o e-mail/);
  });
});

describe('resendInvite', () => {
  it('emite um token novo, invalida o anterior e envia de novo', async () => {
    const created = await createOrganization(adminDb(), INPUT, { now: T0 });
    const first = lastInviteToken();

    const resent = await resendInvite(adminDb(), { gestorEmail: 'ANA@paz.org' }, { now: T0 + MIN });
    expect(resent.delivery).toEqual({ sent: true });
    expect(resent.user).toMatchObject({ id: created.gestor.id, organizationName: 'Igreja da Paz', status: 'invited' });
    expect(mailbox.messages).toHaveLength(2);
    expect(mailbox.messages[1]!.to).toBe('Ana@Paz.org');
    const second = lastInviteToken();
    expect(second).not.toBe(first);
    expect((await inviteTokens(created.gestor.id)).map((r) => r.token_hash)).toEqual([hashAuthToken(second)]);

    const old = await call('POST', '/api/auth/accept-invite', {
      body: { token: first, password: 'senha-do-gestor-1' },
      deps: { now: () => T0 + 2 * MIN },
    });
    expect(old.status).toBe(410);
  });

  it('recusa e-mail desconhecido e usuário que não está convidado, sem alterar nada', async () => {
    const org = await createOrg(t().admin);
    await createUser(t().admin, { org, role: 'gestor', email: 'ativo@paz.org' });

    await expect(resendInvite(adminDb(), { gestorEmail: 'ninguem@paz.org' }, { now: T0 })).rejects.toThrow(
      'Nenhum usuário com o e-mail ninguem@paz.org. Nada foi alterado.',
    );
    await expect(resendInvite(adminDb(), { gestorEmail: 'ativo@paz.org' }, { now: T0 })).rejects.toThrow(/está ativo/);
    expect(await count('auth_tokens')).toBe(0);
    expect(mailbox.messages).toHaveLength(0);
  });
});

describe('parseCliArgs', () => {
  const VALID = ['--name', 'Igreja', '--gestor-name', 'Ana', '--gestor-email', 'ana@paz.org'];
  const message = (argv: string[], env: NodeJS.ProcessEnv = {}) => {
    try {
      parseCliArgs(argv, env);
      return 'aceito';
    } catch (error) {
      expect(error).toBeInstanceOf(CliError);
      return (error as Error).message;
    }
  };

  it('valida com os esquemas do shared e cita a opção', () => {
    expect(parseCliArgs(VALID, {})).toMatchObject({ mode: 'create', origin: PORTAL, dryRun: false, printLink: false });
    expect(message(['--gestor-name', 'Ana', '--gestor-email', 'ana@paz.org'])).toBe('--name: Informe o nome da organização');
    expect(message([...VALID, '--gestor-email', 'ana@'])).toBe('--gestor-email: E-mail inválido');
    expect(message([...VALID, '--origin', 'https://visitantes.skillia.click/convite'])).toMatch(/^--origin: /);
    expect(message([...VALID, '--nome', 'x'])).toBe('Opção desconhecida: --nome.');
    expect(message(['--name', 'Igreja', 'da', 'Paz'])).toMatch(/^Argumento inesperado: "da"/);
    expect(message(['--resend-invite', '--name', 'Igreja', '--gestor-email', 'ana@paz.org'])).toMatch(
      /^Com --resend-invite, informe só --gestor-email/,
    );
    expect(parseCliArgs(['--resend-invite', '--gestor-email', 'ana@paz.org', '--dry-run'], {})).toMatchObject({
      mode: 'resend',
      dryRun: true,
    });
  });
});

describe('runCli', () => {
  type Captured = { code: number; out: string; err: string };
  async function run(argv: string[]): Promise<Captured> {
    const out: string[] = [];
    const err: string[] = [];
    const io: CliIo = {
      connect: async () => ({ db: adminDb(), close: async () => {}, label: 'pglite' }),
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      now: () => T0,
    };
    const code = await runCli(argv, io, {});
    return { code, out: out.join('\n'), err: err.join('\n') };
  }
  const ARGS = ['--name', 'Igreja da Paz', '--gestor-name', 'Ana Souza', '--gestor-email', 'ana@paz.org'];

  it('mostra os ids e nunca o token; com falha no e-mail sai com 2 e o comando de reenvio funciona', async () => {
    mailbox.failWith(new Error('Email address is not verified.'));
    const failed = await run(ARGS);
    expect(failed.code).toBe(EXIT_INVITE_NOT_SENT);
    const { rows } = await t().admin.query<{ org: string; user: string; token_hash: string }>(
      'SELECT o.id AS org, u.id AS "user", a.token_hash FROM organizations o JOIN users u ON u.organization_id = o.id JOIN auth_tokens a ON a.user_id = u.id',
    );
    expect(rows).toHaveLength(1);
    expect(failed.out).toContain(`(id ${rows[0]!.org})`);
    expect(failed.out).toContain(`(id ${rows[0]!.user})`);
    expect(failed.err).toContain('O convite NÃO foi enviado para ana@paz.org: Email address is not verified.');
    expect(failed.err).toContain('npm run org:create -w @visitantes/api -- --resend-invite --gestor-email ana@paz.org');
    expect(`${failed.out}\n${failed.err}`).not.toMatch(/#t=|convite#/);

    mailbox.failWith(null);
    const resent = await run(['--resend-invite', '--gestor-email', 'ana@paz.org']);
    expect(resent.code).toBe(EXIT_OK);
    expect(resent.out).toContain('Convite enviado para ana@paz.org');
    const token = lastInviteToken();
    expect(`${resent.out}\n${resent.err}`).not.toContain(token);
    expect((await inviteTokens(rows[0]!.user)).map((r) => r.token_hash)).toEqual([hashAuthToken(token)]);
  });

  it('--print-link mostra o link com o aviso', async () => {
    const printed = await run([...ARGS, '--print-link']);
    expect(printed.code).toBe(EXIT_OK);
    expect(printed.out).toContain('ATENÇÃO: o link abaixo dá acesso à conta de ana@paz.org');
    expect(printed.out).toContain(`${PORTAL}/convite#t=${lastInviteToken()}`);
  });

  it('--dry-run não grava nem envia; e-mail repetido sai com 1', async () => {
    const dry = await run([...ARGS, '--dry-run']);
    expect(dry.code).toBe(EXIT_OK);
    expect(dry.out).toContain('Dry-run em pglite: nada foi gravado e nenhum e-mail foi enviado.');
    expect([await count('organizations'), await count('users'), mailbox.messages.length]).toEqual([0, 0, 0]);

    expect((await run(ARGS)).code).toBe(EXIT_OK);
    const again = await run(ARGS);
    expect(again.code).toBe(EXIT_FAILED);
    expect(again.err).toMatch(/^Já existe um usuário com o e-mail ana@paz\.org/);
    expect(await count('organizations')).toBe(1);
  });
});

// O Operador roda `npm run org:create`, que empacota o CLI com o esbuild e executa o resultado. Este
// teste roda o mesmo script (lido do package.json, com o arquivo de saída numa pasta temporária, para
// não disputar dist/ com outro `npm test` rodando ao mesmo tempo) sem DSQL_ENDPOINT, então nada chega
// à AWS. Se o bundle não executar o main, o script sairia com 0 e este teste acusa.
describe('script org:create', () => {
  const API_DIR = join(import.meta.dirname, '..', '..');
  const OUTFILE = 'dist/cli/create-org.mjs';
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'create-org-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function runScript(args: string[]) {
    const pkg = JSON.parse(await readFile(join(API_DIR, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    const script = pkg.scripts['org:create'] ?? '';
    expect(script).toContain(`--outfile=${OUTFILE} && node ${OUTFILE}`);
    const command = script.replaceAll(OUTFILE, `'${join(dir, 'create-org.mjs')}'`);
    const bins = [join(API_DIR, 'node_modules', '.bin'), join(API_DIR, '..', 'node_modules', '.bin'), dirname(process.execPath)];
    return promisify(execFile)('/bin/sh', ['-c', `${command} "$@"`, 'org:create', ...args], {
      cwd: API_DIR,
      env: { ...process.env, PATH: [...bins, process.env['PATH'] ?? ''].join(delimiter), DSQL_ENDPOINT: '' },
      timeout: 60_000,
    });
  }

  it('sem DSQL_ENDPOINT sai com código 1 e diz o que falta; argumento inválido também sai com 1', async () => {
    await expect(
      runScript(['--name', 'Igreja da Paz', '--gestor-name', 'Ana Souza', '--gestor-email', 'ana@paz.org']),
    ).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('DSQL_ENDPOINT') });
    await expect(runScript(['--name', 'Igreja da Paz', '--gestor-name', 'Ana', '--gestor-email', 'ana@'])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('--gestor-email: E-mail inválido'),
    });
  }, 60_000);
});
