// Permissões por perfil (design: "Matriz de permissões (`authorize`)").
// Funções puras: a API carrega o recurso já filtrado pela Organização do ator
// e chama `authorize` antes de ler ou alterar qualquer coisa.

export type Role = 'gestor' | 'acolhedor';

export type Actor = { userId: string; orgId: string; role: Role };

/** Visitante visto pela política. `null` quando não há Responsável ou o criador foi removido. */
export type VisitorRef = { orgId: string; responsibleId: string | null; createdBy: string | null };

/** Anotação vista pela política. `authorId` fica `null` quando o autor foi removido. */
export type NoteRef = { orgId: string; authorId: string | null };

/** Recurso que só tem Organização (workflow, etapa, tag, usuário, importação, relatório). */
export type OrgRef = { orgId: string };

export type Resource = VisitorRef | NoteRef | OrgRef;

export type VisitorAction =
  | 'visitor.read'
  | 'visitor.move'
  | 'visitor.annotate'
  | 'visitor.edit'
  | 'visitor.changeResponsible'
  | 'visitor.delete';

/** Ações que, para o Acolhedor, são sempre proibidas. */
export type ManagerAction =
  | 'workflow.configure'
  | 'tag.manage'
  | 'user.manage'
  | 'import.run'
  | 'report.filterByResponsible';

export type Action = VisitorAction | ManagerAction | 'note.edit';

export type Decision = 'allow' | 'not_found' | 'forbidden';

export const VISITOR_ACTIONS: readonly VisitorAction[] = [
  'visitor.read',
  'visitor.move',
  'visitor.annotate',
  'visitor.edit',
  'visitor.changeResponsible',
  'visitor.delete',
];

export const MANAGER_ACTIONS: readonly ManagerAction[] = [
  'workflow.configure',
  'tag.manage',
  'user.manage',
  'import.run',
  'report.filterByResponsible',
];

export const ACTIONS: readonly Action[] = [...VISITOR_ACTIONS, ...MANAGER_ACTIONS, 'note.edit'];

function isVisitorAction(action: Action): action is VisitorAction {
  return action.startsWith('visitor.');
}

function isVisitorRef(resource: Resource | undefined): resource is VisitorRef {
  return resource !== undefined && 'responsibleId' in resource && 'createdBy' in resource;
}

function isNoteRef(resource: Resource | undefined): resource is NoteRef {
  return resource !== undefined && 'authorId' in resource;
}

/**
 * Decide se `actor` pode executar `action` sobre `resource`.
 *
 * Ordem de avaliação (a do design, com uma exceção explícita para `note.edit`):
 * 1. Recurso de outra Organização → `not_found` (2.3, 2.4). Vale para qualquer ação e perfil.
 * 2. `note.edit` → `allow` só para o autor da nota; caso contrário `forbidden` (11.4).
 *    Esta regra vem ANTES da regra "Gestor pode tudo": o requisito 11.4 diz que qualquer
 *    Usuário que não seja o autor recebe `forbidden`, e isso inclui o Gestor
 *    (o portal também só mostra a edição nas notas do próprio usuário, 11.7).
 * 3. Ação de visitante sem um `VisitorRef` → `not_found`. É erro de quem chama; falha fechada.
 * 4. Gestor → `allow` em todo o resto da própria Organização (9.1).
 * 5. Acolhedor em visitante cujo Responsável não é ele (outro ou vazio) → `not_found` (9.2, 9.5).
 * 6. Acolhedor em visitante cujo Responsável é ele:
 *    ler, mover e anotar → `allow` (9.3); editar → `allow` só se também o criou (9.4);
 *    trocar Responsável e excluir → `forbidden` (9.6, 9.7).
 * 7. Acolhedor em configurar workflow, gerenciar tags e usuários, importar e filtrar
 *    relatório por Responsável → `forbidden` (4.7, 5.13, 8.7, 12.15, 13.5).
 *
 * `resource` pode ficar ausente nas ações que só dependem da Organização do ator
 * (por exemplo, criar um workflow).
 */
export function authorize(actor: Actor, action: Action, resource?: Resource): Decision {
  if (resource !== undefined && resource.orgId !== actor.orgId) return 'not_found';

  if (action === 'note.edit') {
    // Autor removido (`authorId` null) nunca coincide com um ator: ninguém edita.
    return isNoteRef(resource) && resource.authorId === actor.userId ? 'allow' : 'forbidden';
  }

  if (isVisitorAction(action)) {
    if (!isVisitorRef(resource)) return 'not_found';
    if (actor.role === 'gestor') return 'allow';
    return acolhedorOnVisitor(actor, action, resource);
  }

  return actor.role === 'gestor' ? 'allow' : 'forbidden';
}

function acolhedorOnVisitor(actor: Actor, action: VisitorAction, visitor: VisitorRef): Decision {
  // Responsável vazio (null) também cai aqui (9.5).
  if (visitor.responsibleId !== actor.userId) return 'not_found';

  switch (action) {
    case 'visitor.read':
    case 'visitor.move':
    case 'visitor.annotate':
      return 'allow';
    case 'visitor.edit':
      return visitor.createdBy === actor.userId ? 'allow' : 'forbidden';
    case 'visitor.changeResponsible':
    case 'visitor.delete':
      return 'forbidden';
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

/**
 * Responsável que será gravado no visitante criado (6.7, 6.8).
 * Acolhedor: sempre ele mesmo, seja qual for o pedido.
 * Gestor: exatamente o pedido, ou `null` quando ausente. A API confere à parte que o
 * usuário pedido está ativo e é da mesma Organização.
 * Em edições, a API só chama esta função quando o campo veio na requisição; para o
 * Acolhedor, trocar o Responsável já é barrado por `authorize('visitor.changeResponsible')`.
 */
export function resolveResponsible(actor: Actor, requested: string | null | undefined): string | null {
  if (actor.role === 'acolhedor') return actor.userId;
  return requested ?? null;
}
