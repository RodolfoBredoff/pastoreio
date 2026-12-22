// Diálogo do visitante (tarefa 16.2; Req. 6.1, 6.2, 6.8, 7.1, 8.5, 9.10, 10.4, 11.1–11.3, 11.5–11.7).
//
// - `{ kind: 'create' }`: "Novo visitante" no workflow aberto (create-visitor-dialog.tsx). Depois de
//   cadastrar, o diálogo passa para o detalhe do visitante novo, com "Visitante cadastrado.", para a
//   pessoa já poder registrar o primeiro contato.
// - `{ kind: 'view', visitorId }`: detalhe, edição, seletor de etapa, histórico e exclusão
//   (visitor-details.tsx).
// Precisa estar dentro do `AuthProvider`: as permissões usam o usuário e a organização de `/api/me`.
import { useState } from 'react';
import type { Actor } from '@visitantes/shared/policy';
import { useAuth } from '../../auth-context';
import { responsibleOptions, tagOptions } from '../board/board-model';
import type { StageJson, TagJson, UserOption } from '../board/types';
import { CreateVisitorDialog } from './create-visitor-dialog';
import type { VisitorJson } from './types';
import { VisitorDetailsDialog } from './visitor-details';

export type { EventJson, NoteJson, VisitorDetailJson, VisitorJson } from './types';

export type VisitorDialogTarget = { kind: 'create' } | { kind: 'view'; visitorId: string };

export type VisitorDialogProps = {
  /** `null`: fechado. */
  target: VisitorDialogTarget | null;
  /** Workflow aberto no quadro (onde o visitante novo entra). */
  workflow: { id: string; name: string };
  /** Etapas desse workflow, em ordem (a primeira é a etapa padrão do cadastro). */
  stages: readonly StageJson[];
  /** Catálogo de tags (`GET /api/tags`). */
  tags: readonly TagJson[] | undefined;
  /** Quem pode ser Responsável (`GET /api/users/assignable`, só o Gestor carrega). */
  users: readonly UserOption[] | undefined;
  onClose: () => void;
  /** Visitante cadastrado (201). */
  onCreated: (visitor: VisitorJson) => void;
  /** Visitante salvo ou movido: o quadro troca o card pela versão da API. */
  onChanged: (visitor: VisitorJson) => void;
  /** Visitante excluído (204). O diálogo deve fechar. */
  onDeleted: (visitorId: string) => void;
};

export function VisitorDialog(props: VisitorDialogProps) {
  const { user, organization, role } = useAuth();
  if (props.target === null || user === null || organization === null || role === null) return null;
  const me: Actor = { userId: user.id, orgId: organization.id, role };
  // Montado de novo a cada abertura: o estado dos formulários recomeça.
  const key = props.target.kind === 'create' ? 'create' : `view:${props.target.visitorId}`;
  return <OpenVisitorDialog key={key} me={me} {...props} target={props.target} />;
}

function OpenVisitorDialog({
  me,
  target,
  workflow,
  stages,
  tags,
  users,
  onClose,
  onCreated,
  onChanged,
  onDeleted,
}: VisitorDialogProps & { me: Actor; target: VisitorDialogTarget }) {
  const [current, setCurrent] = useState<{ visitorId: string; justCreated: boolean } | null>(
    target.kind === 'view' ? { visitorId: target.visitorId, justCreated: false } : null,
  );

  if (current === null) {
    return (
      <CreateVisitorDialog
        me={me}
        workflow={workflow}
        stages={stages}
        tagOptions={tagOptions(tags, [])}
        responsibleOptions={responsibleOptions(users, [])}
        onClose={onClose}
        onCreated={(visitor) => {
          onCreated(visitor);
          setCurrent({ visitorId: visitor.id, justCreated: true });
        }}
      />
    );
  }

  return (
    <VisitorDetailsDialog
      me={me}
      visitorId={current.visitorId}
      stages={stages}
      tagCatalog={tags}
      assignable={users}
      justCreated={current.justCreated}
      onClose={onClose}
      onChanged={onChanged}
      onDeleted={onDeleted}
    />
  );
}
