// Lista de usuários da página `/usuarios`: um cartão por usuário no celular, que vira uma linha em
// colunas a partir de 1024 px. Uma lista só no DOM (sem tabela e cartões duplicados), para o leitor de
// tela e a busca da página verem cada usuário uma vez.
//
// Ações por situação (Req. 4.3, 4.4, 4.5, 4.8):
// | Situação    | Ações                                              |
// |-------------|----------------------------------------------------|
// | Convidado   | Editar, Reenviar convite, Desativar, Remover       |
// | Ativo       | Editar, Desativar, Remover                         |
// | Desativado  | Editar, Reativar, Remover                          |
// O nome acessível de cada botão leva o nome do usuário ("Editar Ana Souza"); o texto visível é só a ação.
import type { ReactNode } from 'react';
import type { UserStatus } from '@visitantes/shared/users';
import { cn } from '../../lib/cn';
import { Badge, type BadgeVariant } from '../ui/badge';
import { Button } from '../ui/button';
import { formatLastSeen, USER_ROLE_LABELS, USER_STATUS_LABELS, type ManagedUser } from './user-types';

export type UserAction = 'edit' | 'invite' | 'deactivate' | 'reactivate' | 'remove';

const ACTION_LABELS: Record<UserAction, string> = {
  edit: 'Editar',
  invite: 'Reenviar convite',
  deactivate: 'Desativar',
  reactivate: 'Reativar',
  remove: 'Remover',
};

/** Ações oferecidas para cada situação, na ordem dos botões. */
export const ACTIONS_BY_STATUS: Record<UserStatus, readonly UserAction[]> = {
  invited: ['edit', 'invite', 'deactivate', 'remove'],
  active: ['edit', 'deactivate', 'remove'],
  deactivated: ['edit', 'reactivate', 'remove'],
};

const STATUS_VARIANTS: Record<UserStatus, BadgeVariant> = {
  invited: 'outline',
  active: 'default',
  deactivated: 'secondary',
};

const ROW_GRID = 'lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-center lg:gap-4';

export type UserListProps = {
  users: readonly ManagedUser[];
  /** Id de quem está usando o portal, marcado como "você". */
  currentUserId: string | null;
  /** Ação direta em andamento (reativar, reenviar convite): o botão carrega e a linha fica travada. */
  pending: { userId: string; action: UserAction } | null;
  onAction: (user: ManagedUser, action: UserAction) => void;
};

export function UserList({ users, currentUserId, pending, onAction }: UserListProps) {
  return (
    <div className="mt-6 rounded-lg border">
      <div
        aria-hidden="true"
        className={cn('hidden border-b px-4 py-2 text-xs font-medium text-muted-foreground', ROW_GRID)}
      >
        <span>Nome e e-mail</span>
        <span>Perfil e situação</span>
        <span>Último acesso</span>
        <span className="sr-only">Ações</span>
      </div>
      <ul aria-label="Usuários" className="divide-y">
        {users.map((user) => (
          <UserRow
            key={user.id}
            user={user}
            isSelf={user.id === currentUserId}
            pending={pending?.userId === user.id ? pending.action : null}
            onAction={(action) => onAction(user, action)}
          />
        ))}
      </ul>
    </div>
  );
}

function UserRow({
  user,
  isSelf,
  pending,
  onAction,
}: {
  user: ManagedUser;
  isSelf: boolean;
  pending: UserAction | null;
  onAction: (action: UserAction) => void;
}) {
  return (
    <li className={cn('grid gap-3 p-4', ROW_GRID)} data-user-id={user.id}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
          <span className="break-words">{user.name}</span>
          {isSelf ? (
            <Badge variant="outline" className="font-normal">
              você
            </Badge>
          ) : null}
        </p>
        <p className="mt-0.5 break-all text-sm text-muted-foreground">{user.email}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Labelled label="Perfil">
          <Badge variant="secondary">{USER_ROLE_LABELS[user.role]}</Badge>
        </Labelled>
        <Labelled label="Situação">
          <Badge variant={STATUS_VARIANTS[user.status]}>{USER_STATUS_LABELS[user.status]}</Badge>
        </Labelled>
      </div>
      <p className="text-sm text-muted-foreground">
        <span className="lg:sr-only">Último acesso: </span>
        <LastSeen iso={user.last_seen_at} />
      </p>
      <div className="flex flex-wrap gap-2 lg:justify-end">
        {ACTIONS_BY_STATUS[user.status].map((action) => (
          <Button
            key={action}
            size="sm"
            variant={action === 'remove' ? 'ghost' : 'outline'}
            className={action === 'remove' ? 'text-destructive hover:text-destructive' : undefined}
            isLoading={pending === action}
            disabled={pending !== null}
            aria-label={`${ACTION_LABELS[action]} ${user.name}`}
            onClick={() => onAction(action)}
          >
            {ACTION_LABELS[action]}
          </Button>
        ))}
      </div>
    </li>
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span>
      <span className="sr-only">{label}: </span>
      {children}
    </span>
  );
}

function LastSeen({ iso }: { iso: string | null }) {
  const text = iso === null ? null : formatLastSeen(iso);
  if (iso === null || text === null) return <>Nunca acessou</>;
  return <time dateTime={iso}>{text}</time>;
}
