// Regra de gestão de usuários: a Organização nunca fica sem Gestor ativo (4.6).

import type { Role } from './policy';

export type UserStatus = 'invited' | 'active' | 'deactivated';

/** Usuário da Organização, só com o que a regra precisa. */
export type UserSummary = { id: string; role: Role; status: UserStatus };

/**
 * Alteração pedida por um Gestor.
 * - `create`: novo usuário (a API cria sempre como `invited`).
 * - `update`: mudança de perfil e/ou status (desativar ou reativar) num único PATCH.
 * - `remove`: remoção definitiva.
 */
export type UserChange =
  | { kind: 'create'; user: UserSummary }
  | { kind: 'update'; userId: string; role?: Role; status?: 'active' | 'deactivated' }
  | { kind: 'remove'; userId: string };

export function isActiveGestor(user: UserSummary): boolean {
  return user.role === 'gestor' && user.status === 'active';
}

function countActiveGestors(org: readonly UserSummary[]): number {
  return org.filter(isActiveGestor).length;
}

/** Lista de usuários depois da alteração. Alvo inexistente deixa a lista igual. */
export function applyUserChange(org: readonly UserSummary[], change: UserChange): UserSummary[] {
  switch (change.kind) {
    case 'create':
      return [...org, change.user];
    case 'update':
      return org.map((u) =>
        u.id === change.userId
          ? { ...u, role: change.role ?? u.role, status: change.status ?? u.status }
          : u,
      );
    case 'remove':
      return org.filter((u) => u.id !== change.userId);
    default: {
      const unreachable: never = change;
      return unreachable;
    }
  }
}

/**
 * `true` se a alteração pode ser aplicada sem deixar a Organização sem Gestor ativo.
 *
 * Recusa quando a alteração reduz a zero os Gestores ativos: desativar, remover ou
 * mudar para Acolhedor o último Gestor ativo. Alterações que não diminuem essa contagem
 * (criar, reativar, promover, mexer em quem não é Gestor ativo) são aceitas.
 * `update` ou `remove` de um id que não está em `org` é recusado.
 */
export function canChangeUser(org: readonly UserSummary[], change: UserChange): boolean {
  if (change.kind !== 'create' && !org.some((u) => u.id === change.userId)) return false;

  const before = countActiveGestors(org);
  const after = countActiveGestors(applyUserChange(org, change));
  return after > 0 || after >= before;
}
