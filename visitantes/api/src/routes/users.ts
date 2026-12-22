// `/api/users`: gestão de usuários da Organização (design, "Endpoints", "Error Handling", "Matriz de
// permissões" e "Data Models"; Req. 4.1–4.8, 6.8).
//
// Permissão: todas as rotas daqui são só do Gestor, inclusive `GET /api/users/assignable` (tabela de
// Endpoints). `authorize(actor, 'user.manage')` roda antes de olhar o id ou o corpo, então o
// Acolhedor recebe 403 em qualquer uma (Req. 4.7) sem saber se o id existe. Usuário de outra
// organização, id inexistente ou malformado: 404 "Não encontrado" (Req. 2.3, 2.4).
//
// Rotas e respostas (`UserBody` = { id, name, email, phone, role, status, created_at, last_seen_at },
// datas em ISO 8601; `last_seen_at` é o último uso de uma sessão, ou null; nunca há hash de senha nem
// token no corpo):
// - GET    /api/users            → 200 { users: UserBody[] }, todos os usuários da organização, em
//                                   ordem de nome (pt-BR) e id.
// - POST   /api/users            { name, email, role, phone? } → 201 { user }. Cria `invited` e o
//                                   convite na mesma transação e manda o e-mail depois do COMMIT
//                                   (Req. 4.1). E-mail já usado em qualquer organização, sem diferença
//                                   de maiúsculas (`email_key`): 409 { error: "Este e-mail já está em
//                                   uso.", field: "email" } (Req. 4.2). Se o SES falhar, o usuário fica
//                                   criado e a resposta é 502 { error: "Usuário criado, mas o convite
//                                   não foi enviado. Use 'Reenviar convite'.", user } (tabela de erros).
// - GET    /api/users/assignable → 200 { users: [{ id, name }] }, os usuários `active` (Req. 6.8).
// - PATCH  /api/users/:id        { name?, phone?, role?, status? } → 200 { user } (Req. 4.3, 4.4).
//                                   `status` é a escolha do Gestor entre liberar (`active`) e bloquear
//                                   (`deactivated`) o acesso, e o e-mail não muda (o esquema não aceita).
// - DELETE /api/users/:id        → 204 (Req. 4.5).
// - POST   /api/users/:id/invite → 204. Só para usuário `invited`; senão 409 "O convite só pode ser
//                                   reenviado para usuários com convite pendente.". Gera um convite
//                                   novo, que invalida os anteriores (Req. 4.8). SES falhou: 502 "O
//                                   convite não foi enviado. Tente de novo em alguns minutos." (o link
//                                   antigo já não vale; o Gestor reenvia).
// Erros comuns: 422 do esquema, com a mensagem do campo (Req. 16.2); 409 "A organização precisa de
// pelo menos um gestor ativo." (Req. 4.6); 503 se o conflito otimista sobrar depois de 3 tentativas.
//
// Situações (`users.status`):
// - desativar (`status: "deactivated"`, de `invited` ou `active`): revoga as sessões abertas na mesma
//   transação (Req. 4.4) e apaga os convites e links de redefinição não usados, para que um link antigo
//   não volte a valer numa reativação. Visitantes, notas e eventos ficam como estão.
// - liberar (`status: "active"`): um desativado que já tinha senha volta a `active`; quem nunca definiu
//   a senha volta a `invited` (só o aceite do convite ativa a conta, Req. 3.4) e o Gestor reenvia o
//   convite. Para `invited` e `active` nada muda.
//
// Regra do último Gestor (Req. 4.6) e concorrência no DSQL:
// Toda alteração que pode tirar um Gestor ativo da contagem (rebaixar, desativar ou remover um Gestor
// ativo) lê os Gestores ativos da organização com `SELECT ... FOR UPDATE` na mesma transação em que
// grava, e decide com `canChangeUser` do `shared`. No DSQL não há travas: o FOR UPDATE faz as linhas
// lidas entrarem na checagem de conflito do COMMIT como se tivessem sido gravadas ("Concurrency control
// in Aurora DSQL": FOR UPDATE conflita com UPDATE, DELETE e outro FOR UPDATE da mesma linha). Só gravar
// o alvo não bastaria: com os Gestores A e B, "A rebaixa B" e "B rebaixa A" ao mesmo tempo gravam
// linhas diferentes, os dois veem 2 Gestores no snapshot e os dois passariam (write skew). Com o FOR
// UPDATE, as duas transações leem {A, B}; a que fizer COMMIT por último falha com 40001, o `withTx`
// repete, a nova leitura mostra só um Gestor ativo e a resposta é 409.
// É suficiente porque toda transação que pode reduzir a contagem passa a "gravar" tudo o que leu para a
// regra: se outra transação mudar uma dessas linhas e fizer COMMIT antes, este COMMIT falha. A leitura
// não fica velha sem que o banco perceba. Linhas que entram no conjunto depois do snapshot (promoção,
// reativação, aceite de convite) só aumentam a contagem e não quebram a regra. Alterações que só podem manter
// ou aumentar a contagem (criar, promover, reativar, mexer em quem não é Gestor ativo, aceitar convite)
// não precisam ler o conjunto: o pior que fazem a uma transação concorrente é ela recusar sem
// necessidade. Uma alteração concorrente do próprio alvo conflita de qualquer jeito, porque as duas
// gravam a linha dele. Não foi preciso gravar numa linha comum: `organizations` não tem coluna de
// versão e o `app_user` só tem SELECT nela, e o FOR UPDATE dispensa uma migration nova.
//
// Remoção (Req. 4.5), em transações separadas, porque o DSQL aceita até 3.000 linhas por transação:
//  1. Guarda e bloqueio: confere a regra do último Gestor, desativa o usuário e revoga as sessões. A
//     partir daqui ele não entra mais nem aceita convite, e nenhum Responsável novo pode apontar para
//     ele (a Req. 6.8 só aceita usuário ativo).
//  2. Lotes de até 2.900 linhas, cada um no seu `withTx`: `visitors.responsible_id = NULL` (também até
//     cerca de 8 MiB de texto por lote; ver repos/users.ts), depois as sessões e os tokens do usuário.
//     `notes.author_name` e `visitor_events.actor_name` não mudam; `author_id`, `actor_id` e os
//     `created_by` ficam com o id antigo (design, "Snapshots de nome").
//  3. Transação final: relê o usuário, confere a regra de novo e, se não sobrou nada dos lotes, apaga
//     a linha. Se sobrou (algo gravado durante os lotes), volta ao passo 2, até 3 rodadas; depois, 503.
// Se a requisição cair no meio, o usuário fica desativado e sem parte das atribuições, e um novo
// DELETE termina o serviço.
//
// E-mail só depois do COMMIT: `withTx` pode repetir a função. O token, o link e o endereço não vão ao
// log (o aviso da falha do SES leva só o resumo do erro, já mascarado).
import { emailKey } from '@visitantes/shared/email';
import { authorize, type Role } from '@visitantes/shared/policy';
import { canChangeUser, isActiveGestor, type UserChange, type UserStatus, type UserSummary } from '@visitantes/shared/users';
import { idSchema, LIMITS, parseInput, userCreateSchema, userUpdateSchema } from '@visitantes/shared/validation';
import { isMailSendError, issueInvite, sendInviteEmail } from '../auth/invite.ts';
import type { AuthSession } from '../auth/session.ts';
import { getDb, type Db, type SqlClient } from '../db/client.ts';
import { withTx } from '../db/retry.ts';
import { assertAllowed, ERROR_MESSAGES, httpError, HttpError, parseOrThrow } from '../errors.ts';
import { json, noContent } from '../http.ts';
import { errorSummary } from '../log.ts';
import { deleteUnusedAuthTokens } from '../repos/auth-tokens.ts';
import { revokeUserSessions } from '../repos/sessions.ts';
import {
  clearResponsibleBatch,
  deleteAuthTokensBatch,
  deleteSessionsBatch,
  deleteUserRow,
  emailKeyInUse,
  findManagedUser,
  findOrganizationName,
  findUserProfile,
  findUserState,
  hasRemovalLeftovers,
  insertInvitedUser,
  listAssignableUsers,
  listOrgUsers,
  lockActiveGestors,
  updateUser,
  type BatchResult,
  type ManagedUser,
  type UserScope,
  type UserState,
} from '../repos/users.ts';
import type { RouteContext, RouteHandler } from '../router.ts';

/** Usuário no corpo das respostas. */
export type UserBody = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  status: UserStatus;
  created_at: string | null;
  last_seen_at: string | null;
};

/** Rodadas de "lotes + transação final" na remoção, antes de desistir com 503. */
export const REMOVAL_MAX_ROUNDS = 3;

const byName = new Intl.Collator('pt-BR', { sensitivity: 'base' });

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

export function userBody(user: ManagedUser): UserBody {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    status: user.status,
    created_at: iso(user.createdAt),
    last_seen_at: iso(user.lastSeenAt),
  };
}

function sortByName<T extends { id: string; name: string }>(items: T[]): T[] {
  return items.sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Sessão do Gestor. Acolhedor: 403 (Req. 4.7). (O `requireSession` de router.ts importado daqui
 * criaria um ciclo entre router.ts e este arquivo.)
 */
function managerSession(ctx: RouteContext): AuthSession {
  if (ctx.auth === null) throw httpError.unauthorized();
  assertAllowed(authorize(ctx.auth.actor, 'user.manage'));
  return ctx.auth;
}

/** Usuário do caminho na organização do ator. Id malformado: 404, como um inexistente. */
function targetScope(ctx: RouteContext, session: AuthSession): UserScope {
  const parsed = parseInput(idSchema, ctx.params['id']);
  if (!parsed.ok) throw httpError.notFound();
  return { orgId: session.actor.orgId, userId: parsed.data };
}

/** Usuário da organização, ou 404. */
async function loadState(tx: SqlClient, scope: UserScope): Promise<UserState> {
  const state = await findUserState(tx, scope);
  if (state === null) throw httpError.notFound();
  return state;
}

/**
 * Recusa com 409 a alteração que deixaria a organização sem Gestor ativo (Req. 4.6), pela regra
 * `canChangeUser` do `shared`. Se o alvo é Gestor ativo, os Gestores ativos são lidos com FOR UPDATE
 * nesta transação (ver o cabeçalho). Se não é, a alteração não reduz a contagem e só ele entra na conta.
 */
async function assertKeepsActiveGestor(tx: SqlClient, orgId: string, target: UserSummary, change: UserChange): Promise<void> {
  let org: UserSummary[] = [target];
  if (isActiveGestor(target)) {
    const gestors = await lockActiveGestors(tx, orgId);
    org = gestors.some((g) => g.id === target.id) ? gestors : [...gestors, target];
  }
  if (!canChangeUser(org, change)) throw httpError.conflict(ERROR_MESSAGES.gestorRequired);
}

/**
 * Situação gravada depois do PATCH (ver "Situações" no cabeçalho). Sem `status` no corpo, não muda.
 */
export function nextStatus(current: Pick<UserState, 'status' | 'hasPassword'>, requested: 'active' | 'deactivated' | undefined): UserStatus {
  if (requested === undefined) return current.status;
  if (requested === 'deactivated') return 'deactivated';
  if (current.status !== 'deactivated') return current.status;
  return current.hasPassword ? 'active' : 'invited';
}

/** Efeitos da desativação na mesma transação: sessões revogadas (Req. 4.4) e links não usados apagados. */
async function onDeactivated(tx: SqlClient, userId: string, now: number): Promise<void> {
  await revokeUserSessions(tx, { userId, now });
  await deleteUnusedAuthTokens(tx, { userId, kind: 'invite' });
  await deleteUnusedAuthTokens(tx, { userId, kind: 'reset' });
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, severity } = error as { code?: unknown; severity?: unknown };
  return code === '23505' && typeof severity === 'string';
}

const emailInUse = () => new HttpError(409, ERROR_MESSAGES.emailInUse, { field: 'email' });

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------

/** `GET /api/users` (Gestor): todos os usuários da organização. */
export const listUsers: RouteHandler = async (ctx) => {
  const { actor } = managerSession(ctx);
  const users = await withTx(getDb(), (tx) => listOrgUsers(tx, actor.orgId));
  return json(200, { users: sortByName(users).map(userBody) });
};

/** `GET /api/users/assignable` (Gestor): quem pode ser Responsável, só id e nome. */
export const listAssignable: RouteHandler = async (ctx) => {
  const { actor } = managerSession(ctx);
  const users = await withTx(getDb(), (tx) => listAssignableUsers(tx, actor.orgId));
  return json(200, { users: sortByName(users) });
};

/** `POST /api/users` (Gestor): cria o usuário `invited` e envia o convite. */
export const createUser: RouteHandler = async (ctx) => {
  const session = managerSession(ctx);
  const input = parseOrThrow(userCreateSchema, ctx.body);
  const key = emailKey(input.email);
  // A chave pode ter mais caracteres que o e-mail ("İ" vira "i" + ponto combinante) e precisa caber
  // em `users.email_key varchar(254)`; senão o INSERT daria 22001 (um 500).
  if (Array.from(key).length > LIMITS.email) {
    throw httpError.validation(`E-mail deve ter no máximo ${LIMITS.email} caracteres`, 'email');
  }
  const now = ctx.now;
  const orgId = session.actor.orgId;

  let created: { user: ManagedUser; token: string; organizationName: string };
  try {
    created = await withTx(getDb(), async (tx) => {
      if (await emailKeyInUse(tx, key)) throw emailInUse();
      const user = await insertInvitedUser(tx, {
        orgId,
        name: input.name,
        email: input.email,
        emailKey: key,
        phone: input.phone ?? null,
        role: input.role,
        now,
      });
      const { token } = await issueInvite(tx, { userId: user.id, now });
      return { user, token, organizationName: await findOrganizationName(tx, orgId) };
    });
  } catch (error) {
    // Outra criação com o mesmo e-mail fez COMMIT entre a conferência e o INSERT
    if (isUniqueViolation(error)) throw emailInUse();
    throw error;
  }

  const body = { user: userBody(created.user) };
  try {
    await sendInviteEmail({
      to: created.user.email,
      name: created.user.name,
      inviterName: session.userName,
      organizationName: created.organizationName,
      token: created.token,
    });
  } catch (error) {
    if (!isMailSendError(error)) throw error;
    ctx.log.warn('users: o convite do usuário criado não foi enviado', { error: errorSummary(error) });
    return json(502, { error: ERROR_MESSAGES.inviteNotSent, ...body });
  }
  return json(201, body);
};

/** `PATCH /api/users/:id` (Gestor): nome, telefone, perfil e situação. */
export const updateUserRoute: RouteHandler = async (ctx) => {
  const session = managerSession(ctx);
  const scope = targetScope(ctx, session);
  const input = parseOrThrow(userUpdateSchema, ctx.body);
  const now = ctx.now;

  const user = await withTx(getDb(), async (tx) => {
    const current = await loadState(tx, scope);
    const role = input.role ?? current.role;
    const status = nextStatus(current, input.status);
    // `invited` e `deactivated` contam igual na regra (nenhum é Gestor ativo): a volta para `invited`
    // é simulada mantendo a situação atual.
    const change: UserChange = {
      kind: 'update',
      userId: scope.userId,
      role,
      ...(status === 'invited' ? {} : { status }),
    };
    await assertKeepsActiveGestor(tx, scope.orgId, current, change);
    await updateUser(tx, {
      ...scope,
      name: input.name ?? current.name,
      phone: input.phone === undefined ? current.phone : input.phone,
      role,
      status,
      now,
    });
    if (status === 'deactivated' && current.status !== 'deactivated') await onDeactivated(tx, scope.userId, now);
    const saved = await findManagedUser(tx, scope);
    if (saved === null) throw new Error('users: usuário sumiu dentro da transação');
    return saved;
  });
  return json(200, { user: userBody(user) });
};

/** `DELETE /api/users/:id` (Gestor): remove o usuário (ver "Remoção" no cabeçalho). */
export const removeUser: RouteHandler = async (ctx) => {
  const session = managerSession(ctx);
  const scope = targetScope(ctx, session);
  const now = ctx.now;
  const db = getDb();

  // 1. Guarda e bloqueio
  await withTx(db, async (tx) => {
    const current = await loadState(tx, scope);
    await assertKeepsActiveGestor(tx, scope.orgId, current, { kind: 'remove', userId: scope.userId });
    if (current.status !== 'deactivated') {
      await updateUser(tx, { ...scope, name: current.name, phone: current.phone, role: current.role, status: 'deactivated', now });
    }
    await onDeactivated(tx, scope.userId, now);
  });

  for (let round = 1; ; round++) {
    // 2. Lotes
    await drain(db, (tx) => clearResponsibleBatch(tx, { ...scope, now }));
    await drain(db, (tx) => deleteSessionsBatch(tx, scope.userId));
    await drain(db, (tx) => deleteAuthTokensBatch(tx, scope.userId));

    // 3. Transação final
    const outcome = await withTx(db, async (tx): Promise<'done' | 'again'> => {
      const current = await findUserState(tx, scope);
      if (current === null) return 'done'; // outra requisição terminou a remoção
      await assertKeepsActiveGestor(tx, scope.orgId, current, { kind: 'remove', userId: scope.userId });
      if (await hasRemovalLeftovers(tx, scope)) return 'again';
      await deleteUserRow(tx, scope);
      return 'done';
    });
    if (outcome === 'done') return noContent();
    if (round >= REMOVAL_MAX_ROUNDS) throw httpError.busy();
  }
};

/** Repete o lote, cada um na sua transação, até ele dizer que não há mais linhas. */
async function drain(db: Db, batch: (tx: SqlClient) => Promise<BatchResult>): Promise<void> {
  for (let more = true; more; ) more = (await withTx(db, batch)).more;
}

/** `POST /api/users/:id/invite` (Gestor): novo convite para quem ainda não aceitou. */
export const resendInvite: RouteHandler = async (ctx) => {
  const session = managerSession(ctx);
  const scope = targetScope(ctx, session);
  const now = ctx.now;

  const pending = await withTx(getDb(), async (tx) => {
    const user = await findUserProfile(tx, { userId: scope.userId, organizationId: scope.orgId });
    if (user === null) throw httpError.notFound();
    if (user.status !== 'invited') throw httpError.conflict(ERROR_MESSAGES.inviteNotPending);
    const { token } = await issueInvite(tx, { userId: user.id, now });
    return { user, token };
  });

  try {
    await sendInviteEmail({
      to: pending.user.email,
      name: pending.user.name,
      inviterName: session.userName,
      organizationName: pending.user.organizationName,
      token: pending.token,
    });
  } catch (error) {
    if (!isMailSendError(error)) throw error;
    ctx.log.warn('users: o convite reenviado não foi enviado', { error: errorSummary(error) });
    throw httpError.badGateway(ERROR_MESSAGES.inviteResendFailed);
  }
  return noContent();
};
