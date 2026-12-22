// Usuário como a API devolve em `/api/users` (api/src/routes/users.ts, `UserBody`), rótulos em
// português e funções de apoio da página `/usuarios`.
import type { Role } from '@visitantes/shared/policy';
import type { UserStatus } from '@visitantes/shared/users';
import { ApiError, MESSAGES } from '../../api-client';

export type ManagedUser = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  status: UserStatus;
  created_at: string | null;
  /** Último uso de uma sessão (a API atualiza no máximo a cada 10 min), ou null. */
  last_seen_at: string | null;
};

export const USER_ROLE_LABELS: Record<Role, string> = {
  gestor: 'Gestor',
  acolhedor: 'Acolhedor',
};

export const USER_STATUS_LABELS: Record<UserStatus, string> = {
  invited: 'Convidado',
  active: 'Ativo',
  deactivated: 'Desativado',
};

const ROLES: readonly string[] = ['gestor', 'acolhedor'];
const STATUSES: readonly string[] = ['invited', 'active', 'deactivated'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Confere um usuário do corpo da API. Formato diferente vira `ApiError` em vez de quebrar a tela. */
export function parseUser(data: unknown): ManagedUser {
  if (isRecord(data)) {
    const { id, name, email, role, status } = data;
    if (
      typeof id === 'string' &&
      id !== '' &&
      typeof name === 'string' &&
      typeof email === 'string' &&
      typeof role === 'string' &&
      ROLES.includes(role) &&
      typeof status === 'string' &&
      STATUSES.includes(status)
    ) {
      return {
        id,
        name,
        email,
        phone: textOrNull(data['phone']),
        role: role as Role,
        status: status as UserStatus,
        created_at: textOrNull(data['created_at']),
        last_seen_at: textOrNull(data['last_seen_at']),
      };
    }
  }
  throw new ApiError(200, MESSAGES.invalidResponse);
}

/** Corpo de `GET /api/users`. */
export function parseUserList(data: unknown): ManagedUser[] {
  if (isRecord(data) && Array.isArray(data['users'])) return data['users'].map(parseUser);
  throw new ApiError(200, MESSAGES.invalidResponse);
}

/** Corpo de `POST /api/users` e `PATCH /api/users/:id`: `{ user }`. */
export function parseUserReply(data: unknown): ManagedUser {
  if (isRecord(data)) return parseUser(data['user']);
  throw new ApiError(200, MESSAGES.invalidResponse);
}

const byName = new Intl.Collator('pt-BR', { sensitivity: 'base' });

/** Mesma ordem da API: nome (pt-BR, sem diferença de maiúsculas e acentos) e id. */
export function sortUsers(users: readonly ManagedUser[]): ManagedUser[] {
  return [...users].sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Troca o usuário de mesmo id, ou acrescenta, e mantém a ordem por nome. */
export function upsertUser(users: readonly ManagedUser[], user: ManagedUser): ManagedUser[] {
  return sortUsers([...users.filter((u) => u.id !== user.id), user]);
}

const lastSeenFormat = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

/** "21/12/2025, 14:03" no horário de São Paulo, ou null se a data não for válida. */
export function formatLastSeen(iso: string): string | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : lastSeenFormat.format(date);
}

/** Caminho de um usuário na API. */
export function userPath(id: string, suffix = ''): string {
  return `/api/users/${encodeURIComponent(id)}${suffix}`;
}
