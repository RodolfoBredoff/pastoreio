// Gestão de usuários da Organização, só para o Gestor (Req. 4.1, 4.3, 4.4, 4.5, 4.8; a rota já fica
// atrás de <RequireRole role="gestor"> em router.tsx, e quem decide de verdade é a API).
//
// - Carrega `GET /api/users` (ordem de nome) e mostra nome, e-mail, perfil, situação e último acesso,
//   com "você" na linha de quem está usando o portal. As ações de cada situação estão em user-list.tsx.
// - Novo usuário: `POST /api/users`. 201 acrescenta o usuário (`invited`) na lista. 502 quer dizer que o
//   usuário foi criado e o convite não saiu: a página mostra a mensagem da API e recarrega a lista, que
//   passa a ter o usuário (o cliente da API não expõe o corpo dos erros, então o `user` do 502 não é lido).
// - Editar: `PATCH /api/users/:id` com nome, telefone e perfil.
// - Desativar (com confirmação): `PATCH { status: "deactivated" }`; a API encerra as sessões.
// - Reativar: `PATCH { status: "active" }`. Quem já tinha senha volta a Ativo; quem nunca definiu volta
//   a Convidado, e a página avisa para reenviar o convite (os links antigos deixaram de valer).
// - Reenviar convite (só Convidado): `POST /api/users/:id/invite`. Um 409 (o convite já foi aceito)
//   também recarrega a lista, para a situação na tela ficar certa.
// - Remover (com confirmação): `DELETE /api/users/:id`. Os visitantes do usuário ficam sem Responsável e
//   as anotações mantêm o nome do autor. Erros (409 do último gestor, 503) ficam no diálogo.
// - O próprio Gestor não é poupado de nenhuma ação: o design não proíbe, e a API recusa com 409 o que
//   deixaria a organização sem gestor ativo. Depois de mudar os próprios dados, a sessão é recarregada
//   (`refresh`): o nome e o perfil do menu se atualizam, e quem se desativou ou se removeu vai para o login.
// - Resultados aparecem no aviso da página (`role="status"` ou `role="alert"`), sem tirar o foco do lugar.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, errorMessage } from '../api-client';
import { useAuth } from '../auth-context';
import { IconAlert } from '../components/icons';
import { PageHeader } from '../components/page-header';
import { PageLoading } from '../components/page-loading';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { makeNotice, PageNotice, type Notice } from '../components/users/page-notice';
import { EditUserDialog, NewUserDialog } from '../components/users/user-form-dialog';
import { UserList, type UserAction } from '../components/users/user-list';
import {
  parseUserList,
  parseUserReply,
  sortUsers,
  upsertUser,
  userPath,
  type ManagedUser,
} from '../components/users/user-types';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; users: ManagedUser[] };

type DialogState =
  | { kind: 'create' }
  | { kind: 'edit' | 'deactivate' | 'remove'; user: ManagedUser }
  | null;

function deactivateText(user: ManagedUser, isSelf: boolean): string {
  const keeps = 'Os visitantes, as anotações e o histórico continuam como estão.';
  return isSelf
    ? `Você perde o acesso agora e sai do sistema. Só outro gestor poderá reativar a sua conta. ${keeps}`
    : `${user.name} perde o acesso agora e as sessões abertas são encerradas. ${keeps} Dá para reativar depois.`;
}

function removeText(user: ManagedUser, isSelf: boolean): string {
  return isSelf
    ? 'Você perde o acesso e sai do sistema. Os visitantes de que você é Responsável ficam sem Responsável, ' +
        'e as anotações continuam com o seu nome como autor. Esta ação não pode ser desfeita.'
    : `${user.name} perde o acesso e sai da lista. Os visitantes de que é Responsável ficam sem Responsável, ` +
        'e as anotações continuam com o nome do autor. Esta ação não pode ser desfeita.';
}

export default function UsuariosPage() {
  const auth = useAuth();
  const currentUserId = auth.user?.id ?? null;
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [dialog, setDialog] = useState<DialogState>(null);
  const [pending, setPending] = useState<{ userId: string; action: UserAction } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Só a resposta do pedido mais recente vale (StrictMode monta duas vezes; recargas podem se sobrepor).
  const generation = useRef(0);

  /** `quiet`: recarga depois de uma ação; mantém a lista atual se falhar. */
  const load = useCallback(async (quiet: boolean) => {
    const current = ++generation.current;
    try {
      const users = parseUserList(await api.get<unknown>('/api/users'));
      if (current === generation.current) setState({ status: 'ready', users: sortUsers(users) });
    } catch (error) {
      if (current === generation.current && !quiet) setState({ status: 'error', message: errorMessage(error) });
    }
  }, []);

  useEffect(() => {
    void load(false);
    return () => {
      generation.current++;
    };
  }, [load]);

  const updateUsers = (change: (users: ManagedUser[]) => ManagedUser[]) => {
    setState((s) => (s.status === 'ready' ? { status: 'ready', users: change(s.users) } : s));
  };

  const isSelf = (user: ManagedUser) => user.id === currentUserId;

  /** Depois de mudar a própria conta: nome e perfil do menu, ou login se a sessão acabou. */
  const afterSelfChange = (user: ManagedUser) => {
    if (isSelf(user)) void auth.refresh();
  };

  const retry = async () => {
    setRetrying(true);
    setState({ status: 'loading' });
    await load(false);
    setRetrying(false);
  };

  const reactivate = async (user: ManagedUser) => {
    setPending({ userId: user.id, action: 'reactivate' });
    try {
      const saved = parseUserReply(await api.patch(userPath(user.id), { status: 'active' }));
      updateUsers((users) => upsertUser(users, saved));
      setNotice(
        makeNotice(
          'success',
          saved.status === 'invited'
            ? `${saved.name} voltou a ter convite pendente, porque ainda não definiu a senha. ` +
                'Use "Reenviar convite" para mandar um novo link.'
            : `Acesso de ${saved.name} reativado.`,
        ),
      );
    } catch (error) {
      setNotice(makeNotice('error', errorMessage(error)));
    } finally {
      setPending(null);
    }
  };

  const resendInvite = async (user: ManagedUser) => {
    setPending({ userId: user.id, action: 'invite' });
    try {
      await api.post(userPath(user.id, '/invite'));
      setNotice(makeNotice('success', `Convite reenviado para ${user.email}.`));
    } catch (error) {
      setNotice(makeNotice('error', errorMessage(error)));
      // 409: o convite não está mais pendente (por exemplo, já foi aceito); a lista mostra a situação nova.
      if (error instanceof ApiError && error.status === 409) void load(true);
    } finally {
      setPending(null);
    }
  };

  const onAction = (user: ManagedUser, action: UserAction) => {
    setNotice(null);
    if (action === 'reactivate') void reactivate(user);
    else if (action === 'invite') void resendInvite(user);
    else setDialog({ kind: action, user });
  };

  const deactivate = async (user: ManagedUser) => {
    const saved = parseUserReply(await api.patch(userPath(user.id), { status: 'deactivated' }));
    updateUsers((users) => upsertUser(users, saved));
    setNotice(makeNotice('success', `Acesso de ${saved.name} desativado. As sessões abertas foram encerradas.`));
    afterSelfChange(saved);
  };

  const remove = async (user: ManagedUser) => {
    await api.delete(userPath(user.id));
    updateUsers((users) => users.filter((u) => u.id !== user.id));
    setNotice(makeNotice('success', `Usuário removido: ${user.name}.`));
    afterSelfChange(user);
  };

  const closeDialog = () => setDialog(null);

  return (
    <>
      <PageHeader
        title="Usuários"
        description="Convide e gerencie quem acessa os visitantes da organização."
        actions={
          state.status === 'ready' ? (
            <Button
              onClick={() => {
                setNotice(null);
                setDialog({ kind: 'create' });
              }}
            >
              Novo usuário
            </Button>
          ) : undefined
        }
      />
      <PageNotice notice={notice} onDismiss={() => setNotice(null)} />

      {state.status === 'loading' ? <PageLoading /> : null}
      {state.status === 'error' ? (
        <div role="alert" className="mt-6 rounded-lg border p-6 text-center">
          <IconAlert className="mx-auto size-6 text-destructive" />
          <p className="mt-2 font-medium">Não foi possível carregar os usuários</p>
          <p className="mt-1 text-sm text-muted-foreground">{state.message}</p>
          <Button className="mt-4" variant="outline" onClick={() => void retry()} isLoading={retrying}>
            Tentar de novo
          </Button>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        state.users.length === 0 ? (
          <p className="mt-6 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            Nenhum usuário cadastrado.
          </p>
        ) : (
          <UserList users={state.users} currentUserId={currentUserId} pending={pending} onAction={onAction} />
        )
      ) : null}

      {dialog?.kind === 'create' ? (
        <NewUserDialog
          onClose={closeDialog}
          onCreated={(user) => {
            closeDialog();
            updateUsers((users) => upsertUser(users, user));
            setNotice(makeNotice('success', `Usuário criado. Convite enviado para ${user.email}.`));
          }}
          onInviteFailed={(message) => {
            closeDialog();
            setNotice(makeNotice('error', message));
            void load(true);
          }}
        />
      ) : null}
      {dialog?.kind === 'edit' ? (
        <EditUserDialog
          user={dialog.user}
          isSelf={isSelf(dialog.user)}
          onClose={closeDialog}
          onSaved={(saved) => {
            closeDialog();
            updateUsers((users) => upsertUser(users, saved));
            setNotice(makeNotice('success', `Dados de ${saved.name} salvos.`));
            afterSelfChange(saved);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={dialog?.kind === 'deactivate'}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        title={dialog?.kind === 'deactivate' ? `Desativar ${dialog.user.name}?` : ''}
        description={dialog?.kind === 'deactivate' ? deactivateText(dialog.user, isSelf(dialog.user)) : ''}
        confirmLabel="Desativar"
        isDestructive
        onConfirm={() => (dialog?.kind === 'deactivate' ? deactivate(dialog.user) : undefined)}
      />
      <ConfirmDialog
        open={dialog?.kind === 'remove'}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        title={dialog?.kind === 'remove' ? `Remover ${dialog.user.name}?` : ''}
        description={dialog?.kind === 'remove' ? removeText(dialog.user, isSelf(dialog.user)) : ''}
        confirmLabel="Remover"
        isDestructive
        onConfirm={() => (dialog?.kind === 'remove' ? remove(dialog.user) : undefined)}
      />
    </>
  );
}
