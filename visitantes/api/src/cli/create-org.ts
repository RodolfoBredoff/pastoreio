// CLI do Operador_Plataforma: cria uma Organização e o primeiro Gestor e envia o convite (Req. 2.1;
// design, "Ferramentas do Operador_Plataforma"). Fica fora da API de propósito: nenhum usuário do
// portal cria organizações, e o `app_user` da Lambda nem pode gravar em `organizations`.
//
// Uso, a partir de visitantes/ (detalhes e o passo a passo da tarefa 20.2 em api/README.md):
//
//   npm run org:create -w @visitantes/api -- --name "Igreja da Paz" \
//     --gestor-name "Ana Souza" --gestor-email ana@igrejadapaz.org [--origin <url>] [--print-link] [--dry-run]
//   npm run org:create -w @visitantes/api -- --resend-invite --gestor-email ana@igrejadapaz.org [--print-link] [--dry-run]
//
// O script empacota este arquivo com o esbuild (dist/cli/create-org.mjs) e roda o resultado: o Node
// não resolve os imports sem extensão do pacote shared, como `./names` em validation.ts.
//
// Ambiente: `DSQL_ENDPOINT` (`terraform -chdir=infra output -raw dsql_endpoint`); credenciais da AWS
// com `dsql:DbConnectAdmin` no cluster e `ses:SendEmail` na identidade skillia.click
// (`AWS_PROFILE=pastoreio`); `SES_FROM_ADDRESS` opcional (padrão nao-responder@skillia.click). O SES
// é chamado na região do cluster (us-east-1, a mesma da identidade), não na do perfil.
//
// Criação, numa transação só (`withTx`, que repete tudo até 3 vezes em conflito do DSQL):
//   1. recusa se já existe usuário com o mesmo `email_key`, em qualquer organização;
//   2. grava a Organização;
//   3. grava o Gestor: `role = gestor`, `status = invited`, sem senha, `email_key` de `emailKey`;
//   4. emite o convite com `issueInvite` (7 dias; o banco guarda só o hash do token).
// Depois do COMMIT, envia o e-mail. Se o envio falhar, as linhas ficam, e o comando sai com 2 e mostra
// como reenviar. `--resend-invite` emite um token novo para um usuário `invited` (o link anterior
// deixa de valer) e envia de novo; serve também para os usuários migrados (tarefa 21.5).
//
// Códigos de saída:
//   0  tudo certo (ou --help, ou --dry-run sem problemas);
//   1  nada foi gravado: argumento inválido, e-mail já cadastrado, usuário não encontrado ou não
//      convidado, falta de DSQL_ENDPOINT ou de credenciais, erro do banco;
//   2  gravado, mas o e-mail do convite não foi enviado.
//
// Nomes repetidos: `organizations` não tem UNIQUE no nome, e igrejas diferentes podem ter o mesmo
// nome. O CLI cria e só avisa quando já existe Organização com a mesma `nameKey`. Repetir o comando
// por engano não duplica nada: o e-mail do Gestor já estará cadastrado e o comando para com 1.
//
// Saída: os ids da Organização e do Gestor, nunca o token nem o link. A exceção é `--print-link`,
// para quando a conta do SES ainda está no sandbox (só entrega a destinatários verificados): o link
// aparece com um aviso, para ser entregue por outro canal. O link dá acesso à conta.
//
// `--dry-run`: valida, conecta como admin e só lê (e-mail já cadastrado, nomes repetidos ou o
// convidado do reenvio). Não grava nada nem envia e-mail; por isso também precisa de DSQL_ENDPOINT.
//
// Testes: cli/create-org.test.ts (PGlite e a caixa de e-mail de teste; nada chama a AWS).
import { parseArgs } from 'node:util';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import type pg from 'pg';
import { INVITE_TTL_MS } from '@visitantes/shared/auth/tokens';
import { emailKey } from '@visitantes/shared/email';
import { LIMITS, organizationCreateSchema, parseInput } from '@visitantes/shared/validation';
import { authLink, type IssuedToken } from '../auth/auth-tokens.ts';
import { issueInvite, sendInviteEmail, type SendInviteInput } from '../auth/invite.ts';
import { allowedOriginFromEnv } from '../auth/origin-guard.ts';
import { connectAdmin, dsqlTargetFromEnv } from '../db/admin-connection.ts';
import type { Db, DbConnection, QueryResult, Row, SqlClient } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { createSesMailer, fromAddressFromEnv, isMailSendError, setMailer } from '../mail/ses.ts';
import { durationText } from '../mail/templates.ts';
import { findOrganizationsNamed, insertInvitedUser, insertOrganization } from '../repos/organizations.ts';
import { findUserForLogin, type UserProfile } from '../repos/users.ts';

export const EXIT_OK = 0;
/** Nada foi gravado. */
export const EXIT_FAILED = 1;
/** A Organização e o Gestor (ou o convite novo) foram gravados, mas o e-mail não foi enviado. */
export const EXIT_INVITE_NOT_SENT = 2;

/** Comando do reenvio, como o Operador digita a partir de visitantes/. */
export const RESEND_COMMAND = 'npm run org:create -w @visitantes/api -- --resend-invite --gestor-email';

export const USAGE = `Cria uma Organização e o primeiro Gestor (convidado) e envia o convite por e-mail.

Uso, a partir de visitantes/:
  npm run org:create -w @visitantes/api -- --name "<organização>" --gestor-name "<nome>" --gestor-email <e-mail> [opções]
  npm run org:create -w @visitantes/api -- --resend-invite --gestor-email <e-mail> [opções]

Opções:
  --name <texto>          Nome da Organização (até ${LIMITS.organizationName} caracteres)
  --gestor-name <texto>   Nome do primeiro Gestor (até ${LIMITS.userName} caracteres)
  --gestor-email <e-mail> E-mail do Gestor; não pode estar cadastrado em nenhuma organização
  --resend-invite         Emite um convite novo para um usuário convidado e envia de novo
                          (o link anterior deixa de valer)
  --origin <url>          Origem do portal no link (padrão: ALLOWED_ORIGIN ou https://visitantes.skillia.click)
  --print-link            Mostra o link do convite na tela (SES no sandbox). O link dá acesso à conta.
  --dry-run               Valida e confere no banco, sem gravar nada e sem enviar e-mail
  -h, --help              Mostra esta ajuda

Ambiente: DSQL_ENDPOINT, credenciais da AWS (AWS_PROFILE=pastoreio) e SES_FROM_ADDRESS (opcional).
Saída: 0 tudo certo; 1 nada foi gravado; 2 gravado, mas o convite não foi enviado.`;

/** Erro do Operador (argumento, e-mail repetido, usuário não convidado). A mensagem já é a da tela. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}

// ---------------------------------------------------------------------------
// Validação da entrada
// ---------------------------------------------------------------------------

export type CreateOrgInput = { name: string; gestorName: string; gestorEmail: string };

export type ValidCreateOrgInput = CreateOrgInput & {
  /** `emailKey(gestorEmail)`, a coluna `users.email_key`. */
  gestorEmailKey: string;
};

export type ResendInput = { gestorEmail: string };
export type ValidResendInput = ResendInput & { gestorEmailKey: string };

const FLAG_OF_FIELD: Readonly<Record<string, string>> = {
  name: '--name',
  gestor_name: '--gestor-name',
  gestor_email: '--gestor-email',
};

const resendSchema = organizationCreateSchema.pick({ gestor_email: true });

function withFlag(field: string | null, message: string): string {
  const flag = field === null ? undefined : FLAG_OF_FIELD[field];
  return flag === undefined ? message : `${flag}: ${message}`;
}

/** A chave pode ter mais caracteres que o e-mail (shared/email.ts) e precisa caber em `varchar(254)`. */
function checkedEmailKey(email: string): string {
  const key = emailKey(email);
  if (Array.from(key).length > LIMITS.email) {
    throw new CliError(`--gestor-email: E-mail deve ter no máximo ${LIMITS.email} caracteres`);
  }
  return key;
}

/** Valida com `organizationCreateSchema` do `shared`. Lança `CliError` com a opção e a mensagem do campo. */
export function validateCreateOrgInput(raw: Partial<CreateOrgInput>): ValidCreateOrgInput {
  const parsed = parseInput(organizationCreateSchema, {
    name: raw.name,
    gestor_name: raw.gestorName,
    gestor_email: raw.gestorEmail,
  });
  if (!parsed.ok) throw new CliError(withFlag(parsed.field, parsed.message));
  const { name, gestor_name: gestorName, gestor_email: gestorEmail } = parsed.data;
  return { name, gestorName, gestorEmail, gestorEmailKey: checkedEmailKey(gestorEmail) };
}

export function validateResendInput(raw: Partial<ResendInput>): ValidResendInput {
  const parsed = parseInput(resendSchema, { gestor_email: raw.gestorEmail });
  if (!parsed.ok) throw new CliError(withFlag(parsed.field, parsed.message));
  const gestorEmail = parsed.data.gestor_email;
  return { gestorEmail, gestorEmailKey: checkedEmailKey(gestorEmail) };
}

const ORIGIN_MESSAGE =
  '--origin: informe só a origem do portal, como https://visitantes.skillia.click (https e sem caminho)';

/** Origem do portal para o link: https (ou http em localhost), sem caminho, query nem fragmento. */
export function parseOrigin(value: string): string {
  const trimmed = value.trim().replace(/\/$/, '');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new CliError(ORIGIN_MESSAGE);
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const protocolOk = url.protocol === 'https:' || (url.protocol === 'http:' && local);
  if (!protocolOk || url.origin.toLowerCase() !== trimmed.toLowerCase()) throw new CliError(ORIGIN_MESSAGE);
  return url.origin;
}

// ---------------------------------------------------------------------------
// Banco
// ---------------------------------------------------------------------------

/**
 * `Db` de uma conexão só, para `withTx`: o CLI roda uma transação por vez na conexão admin. Uma
 * conexão devolvida com `release(true)` (o ROLLBACK falhou) não é mais usada.
 */
export function singleConnectionDb(client: SqlClient): Db {
  let lent = false;
  let broken = false;
  return {
    async connect(): Promise<DbConnection> {
      if (broken) throw new Error('A conexão com o banco caiu. Rode o comando de novo.');
      if (lent) throw new Error('create-org: a conexão já está emprestada (connect() dentro de withTx)');
      lent = true;
      let released = false;
      return {
        query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
          if (released) return Promise.reject(new Error('create-org: query() depois de release()'));
          return client.query<R>(text, params);
        },
        release(destroy = false) {
          if (released) return;
          released = true;
          lent = false;
          if (destroy) broken = true;
        },
      };
    },
  };
}

/** `SqlClient` sobre o `pg.Client` de `connectAdmin`. */
function pgSqlClient(client: pg.Client): SqlClient {
  return {
    async query<R extends Row = Row>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
      const result = await client.query<R>(text, params);
      return { rows: result.rows, rowCount: result.rowCount };
    },
  };
}

const STATUS_LABEL: Readonly<Record<string, string>> = {
  invited: 'convidado',
  active: 'ativo',
  deactivated: 'desativado',
};

function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

/** Aspas simples quando o e-mail tem caractere que o shell interpretaria (o esquema aceita `'`). */
function shellArg(value: string): string {
  return /^[A-Za-z0-9@._+-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

export function resendCommand(email: string): string {
  return `${RESEND_COMMAND} ${shellArg(email)}`;
}

/** Usuário que já tem o `email_key` (em qualquer organização) ou `null`. */
async function userWithEmailKey(sql: SqlClient, key: string): Promise<UserProfile | null> {
  const user = await findUserForLogin(sql, key);
  if (user === null) return null;
  return {
    id: user.id,
    organizationId: user.organizationId,
    organizationName: user.organizationName,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
  };
}

function emailTaken(email: string, existing: UserProfile | null): CliError {
  const where =
    existing === null ? '' : ` (organização "${existing.organizationName}", situação ${statusLabel(existing.status)})`;
  const lines = [`Já existe um usuário com o e-mail ${email}${where}. Nada foi criado.`];
  if (existing?.status === 'invited') lines.push(`Para reenviar o convite: ${resendCommand(existing.email)}`);
  return new CliError(lines.join('\n'));
}

async function refuseTakenEmail(sql: SqlClient, input: ValidCreateOrgInput): Promise<void> {
  const existing = await userWithEmailKey(sql, input.gestorEmailKey);
  if (existing !== null) throw emailTaken(input.gestorEmail, existing);
}

/** 23505 na UNIQUE de `users.email_key`: outra execução cadastrou o mesmo e-mail ao mesmo tempo. */
function isEmailKeyViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, constraint } = error as { code?: unknown; constraint?: unknown };
  return code === '23505' && (typeof constraint !== 'string' || constraint.includes('email_key'));
}

async function findInvitee(sql: SqlClient, input: ValidResendInput): Promise<UserProfile> {
  const user = await userWithEmailKey(sql, input.gestorEmailKey);
  if (user === null) throw new CliError(`Nenhum usuário com o e-mail ${input.gestorEmail}. Nada foi alterado.`);
  if (user.status !== 'invited') {
    throw new CliError(
      `O usuário ${user.email} (organização "${user.organizationName}") está ${statusLabel(user.status)}: ` +
        'o convite só serve para conta convidada. Nada foi alterado.',
    );
  }
  return user;
}

// ---------------------------------------------------------------------------
// Operações
// ---------------------------------------------------------------------------

export type InviteDeps = {
  /** Epoch ms da operação: `created_at` das linhas e início do prazo do convite. */
  now: number;
  /** Origem do portal no link. Padrão: `ALLOWED_ORIGIN` ou a de produção. */
  origin?: string;
  /** Envio do convite, chamado uma vez depois do COMMIT. Padrão: `sendInviteEmail`. */
  sendInvite?: (input: SendInviteInput) => Promise<void>;
};

/** Resultado do envio. Em falha, as linhas já estão gravadas. */
export type InviteDelivery = { sent: true } | { sent: false; error: unknown };

export type CreateOrgResult = {
  organization: { id: string; name: string };
  gestor: { id: string; name: string; email: string };
  /** Epoch ms */
  inviteExpiresAt: number;
  /** Organizações que já existiam com o mesmo nome (`nameKey`). Só aviso. */
  sameName: { id: string; name: string }[];
  delivery: InviteDelivery;
};

export type ResendResult = {
  user: UserProfile;
  /** Epoch ms */
  inviteExpiresAt: number;
  delivery: InviteDelivery;
};

/** Envia depois do COMMIT. Qualquer falha aqui vira `sent: false`: as linhas já existem. */
async function deliver(deps: InviteDeps, input: SendInviteInput): Promise<InviteDelivery> {
  const send = deps.sendInvite ?? sendInviteEmail;
  try {
    await send(deps.origin === undefined ? input : { ...input, origin: deps.origin });
    return { sent: true };
  } catch (error) {
    return { sent: false, error };
  }
}

/**
 * Cria a Organização, o primeiro Gestor `invited` e o convite numa transação e, depois do COMMIT,
 * envia o e-mail. `db` precisa entrar como `admin` (o `app_user` não grava em `organizations`).
 * Lança `CliError` sem gravar nada se a entrada for inválida ou o e-mail já estiver cadastrado.
 */
export async function createOrganization(
  db: Db,
  raw: Partial<CreateOrgInput>,
  deps: InviteDeps,
): Promise<CreateOrgResult> {
  const input = validateCreateOrgInput(raw);
  const { now } = deps;
  let created: { organizationId: string; gestorId: string; sameName: CreateOrgResult['sameName']; invite: IssuedToken };
  try {
    created = await withTx(db, async (tx) => {
      await refuseTakenEmail(tx, input);
      const sameName = await findOrganizationsNamed(tx, input.name);
      const organizationId = await insertOrganization(tx, { name: input.name, now });
      const gestorId = await insertInvitedUser(tx, {
        organizationId,
        name: input.gestorName,
        email: input.gestorEmail,
        emailKey: input.gestorEmailKey,
        role: 'gestor',
        now,
      });
      const invite = await issueInvite(tx, { userId: gestorId, now });
      return { organizationId, gestorId, sameName, invite };
    });
  } catch (error) {
    if (isEmailKeyViolation(error)) throw emailTaken(input.gestorEmail, null);
    throw error;
  }

  const delivery = await deliver(deps, {
    to: input.gestorEmail,
    name: input.gestorName,
    inviterName: null,
    organizationName: input.name,
    token: created.invite.token,
  });
  return {
    organization: { id: created.organizationId, name: input.name },
    gestor: { id: created.gestorId, name: input.gestorName, email: input.gestorEmail },
    inviteExpiresAt: created.invite.expiresAt,
    sameName: created.sameName,
    delivery,
  };
}

/**
 * Emite um convite novo para o usuário `invited` com esse e-mail (invalida os anteriores) e, depois
 * do COMMIT, envia. Lança `CliError` sem alterar nada se o usuário não existe ou não está `invited`.
 */
export async function resendInvite(db: Db, raw: Partial<ResendInput>, deps: InviteDeps): Promise<ResendResult> {
  const input = validateResendInput(raw);
  const issued = await withTx(db, async (tx) => {
    const user = await findInvitee(tx, input);
    return { user, invite: await issueInvite(tx, { userId: user.id, now: deps.now }) };
  });
  const delivery = await deliver(deps, {
    to: issued.user.email,
    name: issued.user.name,
    inviterName: null,
    organizationName: issued.user.organizationName,
    token: issued.invite.token,
  });
  return { user: issued.user, inviteExpiresAt: issued.invite.expiresAt, delivery };
}

export type CreateOrgPlan = { input: ValidCreateOrgInput; sameName: { id: string; name: string }[] };

/** `--dry-run` da criação: as mesmas checagens, só com leituras. Lança `CliError` como `createOrganization`. */
export async function planOrganization(db: Db, raw: Partial<CreateOrgInput>): Promise<CreateOrgPlan> {
  const input = validateCreateOrgInput(raw);
  const sameName = await withTx(db, async (tx) => {
    await refuseTakenEmail(tx, input);
    return findOrganizationsNamed(tx, input.name);
  });
  return { input, sameName };
}

/** `--dry-run` do reenvio: o convidado que receberia o convite novo. */
export async function planResend(db: Db, raw: Partial<ResendInput>): Promise<UserProfile> {
  const input = validateResendInput(raw);
  return withTx(db, (tx) => findInvitee(tx, input));
}

// ---------------------------------------------------------------------------
// Linha de comando
// ---------------------------------------------------------------------------

const OPTIONS = {
  name: { type: 'string' },
  'gestor-name': { type: 'string' },
  'gestor-email': { type: 'string' },
  origin: { type: 'string' },
  'resend-invite': { type: 'boolean' },
  'print-link': { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

type CommonArgs = { origin: string; dryRun: boolean; printLink: boolean };

export type CliArgs =
  | { mode: 'help' }
  | ({ mode: 'create'; input: ValidCreateOrgInput } & CommonArgs)
  | ({ mode: 'resend'; input: ValidResendInput } & CommonArgs);

function argsError(error: unknown): CliError {
  const code = (error as { code?: unknown }).code;
  const message = error instanceof Error ? error.message : String(error);
  const quoted = /'([^']*)'/.exec(message)?.[1];
  switch (code) {
    case 'ERR_PARSE_ARGS_UNKNOWN_OPTION':
      return new CliError(`Opção desconhecida${quoted === undefined ? '' : `: ${quoted}`}.`);
    case 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE':
      return new CliError(
        `Valor ausente ou inválido${quoted === undefined ? '' : ` em ${quoted.split(' ')[0]}`}. Use --opcao "valor".`,
      );
    case 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL':
      return new CliError(
        `Argumento inesperado${quoted === undefined ? '' : `: "${quoted}"`}. ` +
          'Ponha entre aspas os valores com espaço, como --name "Igreja da Paz".',
      );
    default:
      return new CliError(`Argumentos inválidos (${message}).`);
  }
}

function readOptions(argv: readonly string[]) {
  try {
    return parseArgs({ args: [...argv], options: OPTIONS, strict: true, allowPositionals: false }).values;
  } catch (error) {
    throw argsError(error);
  }
}

/** Lê e valida os argumentos, sem tocar no banco. Lança `CliError`. */
export function parseCliArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): CliArgs {
  const values = readOptions(argv);
  if (values.help === true) return { mode: 'help' };
  const common: CommonArgs = {
    origin: parseOrigin(values.origin ?? allowedOriginFromEnv(env)),
    dryRun: values['dry-run'] === true,
    printLink: values['print-link'] === true,
  };
  if (values['resend-invite'] === true) {
    const extra = (['name', 'gestor-name'] as const).filter((flag) => values[flag] !== undefined);
    if (extra.length > 0) {
      throw new CliError(`Com --resend-invite, informe só --gestor-email (tire ${extra.map((f) => `--${f}`).join(' e ')}).`);
    }
    return { mode: 'resend', input: validateResendInput({ gestorEmail: values['gestor-email'] }), ...common };
  }
  return {
    mode: 'create',
    input: validateCreateOrgInput({
      name: values.name,
      gestorName: values['gestor-name'],
      gestorEmail: values['gestor-email'],
    }),
    ...common,
  };
}

/** Conexão admin já aberta. `label` aparece na saída do dry-run (o endpoint do cluster). */
export type CliConnection = { db: Db; close: () => Promise<void>; label: string };

export type CliIo = {
  /** Chamado só depois de validar os argumentos. */
  connect: () => Promise<CliConnection>;
  out: (line: string) => void;
  err: (line: string) => void;
  now: () => number;
};

function errorText(error: unknown): string {
  if (error instanceof CliError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? `${message} (SQLSTATE ${code})` : message;
}

/** Causa da falha do envio, para a tela do Operador (o erro do SES, sem o corpo da mensagem). */
function causeText(error: unknown): string {
  const cause = isMailSendError(error) ? error.cause : error;
  if (cause instanceof Error) return cause.name === 'Error' ? cause.message : `${cause.name}: ${cause.message}`;
  return String(cause);
}

const SAO_PAULO = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'short',
  timeStyle: 'short',
});

function printLink(io: CliIo, link: string | undefined, email: string): void {
  if (link === undefined) return;
  io.out('');
  io.out(`ATENÇÃO: o link abaixo dá acesso à conta de ${email} até ser usado ou expirar.`);
  io.out('Entregue só a essa pessoa, por um canal privado. Não cole em chat, ticket, issue nem log.');
  io.out(link);
  io.out('');
}

function report(
  io: CliIo,
  delivery: InviteDelivery,
  info: { email: string; expiresAt: number; kept: string },
): number {
  if (delivery.sent) {
    io.out(
      `Convite enviado para ${info.email}. O link vale até ${SAO_PAULO.format(info.expiresAt)} ` +
        '(horário de Brasília) e só pode ser usado uma vez.',
    );
    return EXIT_OK;
  }
  io.err(`O convite NÃO foi enviado para ${info.email}: ${causeText(delivery.error)}`);
  io.err(`${info.kept} Para emitir um convite novo e enviar de novo (o link anterior deixa de valer):`);
  io.err(`  ${resendCommand(info.email)}`);
  io.err(
    'Com a conta do SES no sandbox, só destinatários verificados recebem. Nesse caso, --print-link mostra o link ' +
      'para entrega por outro canal.',
  );
  return EXIT_INVITE_NOT_SENT;
}

function warnSameName(io: CliIo, sameName: readonly { id: string; name: string }[]): void {
  for (const org of sameName) {
    io.err(`Aviso: já existia uma organização com o mesmo nome: "${org.name}" (id ${org.id}).`);
  }
}

async function execute(args: Exclude<CliArgs, { mode: 'help' }>, conn: CliConnection, io: CliIo): Promise<number> {
  let link: string | undefined;
  const deps: InviteDeps = {
    now: io.now(),
    origin: args.origin,
    sendInvite: async (input) => {
      // O link é montado antes do envio, para aparecer mesmo se o SES recusar o destinatário.
      if (args.printLink) link = authLink('invite', input.token, input.origin ?? args.origin);
      await sendInviteEmail(input);
    },
  };
  const validity = durationText(INVITE_TTL_MS);

  if (args.mode === 'create') {
    if (args.dryRun) {
      const plan = await planOrganization(conn.db, args.input);
      io.out(`Dry-run em ${conn.label}: nada foi gravado e nenhum e-mail foi enviado.`);
      io.out(`Seria criada a organização "${plan.input.name}".`);
      io.out(`Seria criado o Gestor "${plan.input.gestorName}" <${plan.input.gestorEmail}>, convidado e sem senha.`);
      io.out(`O convite sairia de ${fromAddressFromEnv()}, com link para ${args.origin}/convite, válido por ${validity}.`);
      warnSameName(io, plan.sameName);
      return EXIT_OK;
    }
    const result = await createOrganization(conn.db, args.input, deps);
    warnSameName(io, result.sameName);
    io.out(`Organização criada: "${result.organization.name}" (id ${result.organization.id}).`);
    io.out(`Gestor convidado: "${result.gestor.name}" <${result.gestor.email}> (id ${result.gestor.id}).`);
    printLink(io, link, result.gestor.email);
    return report(io, result.delivery, {
      email: result.gestor.email,
      expiresAt: result.inviteExpiresAt,
      kept: 'A organização e o Gestor continuam gravados.',
    });
  }

  if (args.dryRun) {
    const user = await planResend(conn.db, args.input);
    io.out(`Dry-run em ${conn.label}: nada foi gravado e nenhum e-mail foi enviado.`);
    io.out(
      `O convite de "${user.name}" <${user.email}> (organização "${user.organizationName}", id ${user.id}) ` +
        `seria trocado por um novo, válido por ${validity}, e enviado de ${fromAddressFromEnv()}.`,
    );
    return EXIT_OK;
  }
  const result = await resendInvite(conn.db, args.input, deps);
  io.out(
    `Convite novo emitido para "${result.user.name}" <${result.user.email}> ` +
      `(organização "${result.user.organizationName}", id ${result.user.id}). O anterior deixou de valer.`,
  );
  printLink(io, link, result.user.email);
  return report(io, result.delivery, {
    email: result.user.email,
    expiresAt: result.inviteExpiresAt,
    kept: 'O convite novo está gravado.',
  });
}

/** Roda o CLI e devolve o código de saída. Não lança. */
export async function runCli(argv: readonly string[], io: CliIo, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let args: CliArgs;
  try {
    args = parseCliArgs(argv, env);
  } catch (error) {
    io.err(errorText(error));
    io.err('Use --help para ver o uso.');
    return EXIT_FAILED;
  }
  if (args.mode === 'help') {
    io.out(USAGE);
    return EXIT_OK;
  }

  let conn: CliConnection;
  try {
    conn = await io.connect();
  } catch (error) {
    io.err(errorText(error));
    io.err('Nada foi gravado. Confira DSQL_ENDPOINT e as credenciais (AWS_PROFILE=pastoreio; aws sso login --profile pastoreio).');
    return EXIT_FAILED;
  }
  try {
    return await execute(args, conn, io);
  } catch (error) {
    io.err(errorText(error));
    if (!(error instanceof CliError)) {
      io.err(
        'Nada foi gravado, a menos que a conexão tenha caído durante o COMMIT. Antes de repetir, rode com --dry-run: ' +
          'se o Gestor já tiver sido criado, o e-mail aparece como já cadastrado.',
      );
    }
    return EXIT_FAILED;
  } finally {
    await conn.close().catch(() => {});
  }
}

/** Conexão admin no cluster de `DSQL_ENDPOINT` e o mailer do SES na região dele. */
async function connectToCluster(): Promise<CliConnection> {
  const target = dsqlTargetFromEnv();
  setMailer(createSesMailer({ client: new SESv2Client({ region: target.region }) }));
  const client = await connectAdmin(target, 'visitantes-create-org');
  return { db: singleConnectionDb(pgSqlClient(client)), close: () => client.end(), label: target.endpoint };
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2), {
    connect: connectToCluster,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    now: () => Date.now(),
  });
}
