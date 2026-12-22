// Quadro kanban (design, "Portal_Visitantes"; Req. 7.1, 7.4, 8.6, 10.1–10.4, 10.6, 10.8–10.10).
//
// - Seletor de workflow (`?workflow=<id>` na URL; sem ele, o primeiro ativo). Arquivados abrem só
//   para consulta: sem mover cards e sem "Novo visitante".
// - Uma coluna por etapa, na ordem das etapas, com a cor e a contagem; cards na ordem da API.
// - Movimentação por arrastar e soltar (desktop) e pelos botões ← → do card (toque e teclado), com
//   atualização otimista que volta em caso de erro e mostra a mensagem da API (components/board/use-board.ts).
// - Busca por nome e filtros por tag, Responsável (só Gestor) e "Somente atrasados", aplicados com o
//   `filterBoard` do shared e guardados na URL (components/board/board-query.ts).
// - "Atrasado" e os dias na etapa usam o relógio do navegador (`isOverdue`, `daysInStage`), o mesmo
//   instante do filtro, e não os campos `overdue` e `days_in_stage` da resposta.
//
// Diálogos: o do visitante (abrir pelo card, "Novo visitante") é o `VisitorDialog` (16.2) e o de
// configuração do workflow (só Gestor) é o `WorkflowConfigDialog` (16.3). Os pontos de entrada estão
// marcados abaixo.
import { useCallback, useMemo, useRef, useState } from 'react';
import { filterBoard } from '@visitantes/shared/board-filter';
import { isOverdue } from '@visitantes/shared/overdue';
import { authorize } from '@visitantes/shared/policy';
import { useAuth } from '../auth-context';
import { BoardColumns } from '../components/board/board-columns';
import { BoardFilterBar } from '../components/board/board-filters';
import { IconPlus, IconSettings } from '../components/board/board-icons';
import { pickWorkflow, responsibleOptions, tagOptions, toBoardItems } from '../components/board/board-model';
import { EmptyState, LoadError, MoveErrorToast } from '../components/board/board-notices';
import { hasActiveFilters, toBoardFilter } from '../components/board/board-query';
import type { CardJson, StageJson, TagJson, UserOption, WorkflowJson } from '../components/board/types';
import { useBoard } from '../components/board/use-board';
import { useBoardQuery } from '../components/board/use-board-query';
import { useNow } from '../components/board/use-now';
import { useResource } from '../components/board/use-resource';
import { WorkflowPicker } from '../components/board/workflow-picker';
import { PageHeader } from '../components/page-header';
import { PageLoading } from '../components/page-loading';
import { Button } from '../components/ui/button';
import { VisitorDialog, type VisitorDialogTarget } from '../components/visitor/visitor-dialog';
import { WorkflowConfigDialog, type WorkflowChangeEvent } from '../components/workflow-config/workflow-config-dialog';

const NO_STAGES: readonly StageJson[] = [];
const NO_CARDS: readonly CardJson[] = [];

export default function QuadroPage() {
  const { user, organization, role } = useAuth();
  const isGestor = role === 'gestor';
  const canConfigure =
    user !== null &&
    organization !== null &&
    role !== null &&
    authorize({ userId: user.id, orgId: organization.id, role }, 'workflow.configure', { orgId: organization.id }) === 'allow';

  const { query, setWorkflowId, setFilters, clearFilters } = useBoardQuery();
  const workflows = useResource<{ workflows: WorkflowJson[] }>('/api/workflows');
  const catalog = useResource<{ tags: TagJson[] }>('/api/tags');
  const assignable = useResource<{ users: UserOption[] }>(isGestor ? '/api/users/assignable' : null);
  const workflowList = workflows.data?.workflows ?? [];
  const workflow = pickWorkflow(workflowList, query.workflowId);
  const board = useBoard(workflow?.id ?? null);
  const now = useNow();

  // ---- Pontos de entrada dos diálogos ----
  // 16.2: diálogo do visitante, pelo card (detalhe, edição, histórico e seletor de etapa) ou por
  // "Novo visitante" (cadastro no workflow aberto). Salvar ou mover atualiza o card com
  // `board.applyVisitor`; cadastrar e excluir recarregam o quadro (renderizado no fim da página).
  const [visitorTarget, setVisitorTarget] = useState<VisitorDialogTarget | null>(null);
  const openVisitor = useCallback((visitorId: string) => setVisitorTarget({ kind: 'view', visitorId }), []);
  const newVisitor = useCallback(() => setVisitorTarget({ kind: 'create' }), []);
  // 16.3: WorkflowConfigDialog. O workflow é guardado ao abrir: o diálogo trabalha na própria cópia e
  // mostra o resultado da exclusão nele mesmo, mesmo que o quadro já tenha trocado de workflow por baixo.
  const [workflowDialog, setWorkflowDialog] = useState<{ mode: 'create' | 'edit'; workflow: WorkflowJson | null } | null>(
    null,
  );
  const removedWorkflowId = useRef<string | null>(null);
  const configureWorkflow = useCallback(() => setWorkflowDialog({ mode: 'edit', workflow }), [workflow]);
  const newWorkflow = useCallback(() => setWorkflowDialog({ mode: 'create', workflow: null }), []);
  const onWorkflowChanged = (event: WorkflowChangeEvent) => {
    workflows.reload();
    if (event.type === 'created') setWorkflowId(event.workflow.id);
    else if (event.type === 'renamed' || event.type === 'stagesChanged') board.reload();
    else if (event.type === 'deleted') removedWorkflowId.current = event.workflow.id;
  };
  // Ao fechar depois de excluir o workflow aberto, o quadro passa para outro (ativo, se houver).
  const closeWorkflowDialog = () => {
    setWorkflowDialog(null);
    const removed = removedWorkflowId.current;
    removedWorkflowId.current = null;
    if (removed === null || query.workflowId !== removed) return;
    const others = workflowList.filter((w) => w.id !== removed);
    const next = others.find((w) => w.archived_at === null) ?? others[0];
    if (next !== undefined) setWorkflowId(next.id);
  };

  const data = board.board;
  const stages = data?.stages ?? NO_STAGES;
  const cards = data?.visitors ?? NO_CARDS;
  const archived = (data?.workflow.archived_at ?? workflow?.archived_at ?? null) !== null;
  const items = useMemo(() => toBoardItems(stages, cards), [stages, cards]);
  const visibleCards = filterBoard(items, toBoardFilter(query, isGestor), now).map((item) => item.card);
  const overdueCount = items.filter((item) => isOverdue(item.stage, item.stageEnteredAt, now)).length;
  const filtered = hasActiveFilters(isGestor ? query : { ...query, responsibleId: undefined });
  const totals = useMemo(() => {
    const map = new Map<string, number>();
    for (const card of cards) map.set(card.stage_id, (map.get(card.stage_id) ?? 0) + 1);
    return map;
  }, [cards]);
  const boardReady = board.status === 'ready' && stages.length > 0;

  const newWorkflowButton = (
    <Button variant="outline" onClick={newWorkflow}>
      <IconPlus />
      Novo workflow
    </Button>
  );

  const actions =
    workflow === null ? undefined : (
      <>
        {canConfigure ? newWorkflowButton : null}
        {canConfigure ? (
          <Button variant="outline" onClick={configureWorkflow}>
            <IconSettings />
            Configurar workflow
          </Button>
        ) : null}
        {boardReady && !archived ? (
          <Button onClick={newVisitor}>
            <IconPlus />
            Novo visitante
          </Button>
        ) : null}
      </>
    );

  const retryBoard = () => {
    workflows.reload();
    board.reload();
  };

  let content;
  if (workflows.status === 'error') {
    content = <LoadError message={workflows.error ?? ''} onRetry={workflows.reload} />;
  } else if (workflows.status !== 'ready') {
    content = <PageLoading />;
  } else if (workflow === null) {
    content = (
      <EmptyState action={canConfigure ? newWorkflowButton : undefined}>
        {canConfigure
          ? 'Nenhum workflow criado. Crie o primeiro para começar a acompanhar os visitantes.'
          : 'Nenhum workflow disponível. Peça ao gestor de acolhimento para criar um.'}
      </EmptyState>
    );
  } else {
    let boardContent;
    if (board.status === 'error') {
      boardContent = <LoadError message={board.error ?? ''} onRetry={retryBoard} />;
    } else if (board.status !== 'ready') {
      boardContent = <PageLoading />;
    } else if (stages.length === 0) {
      boardContent = (
        <EmptyState>
          {canConfigure
            ? 'Este workflow ainda não tem etapas. Use "Configurar workflow" para adicioná-las.'
            : 'Este workflow ainda não tem etapas. Peça ao gestor de acolhimento para configurá-lo.'}
        </EmptyState>
      );
    } else {
      let hint: string | null = null;
      if (cards.length === 0) {
        if (archived) hint = 'Nenhum visitante neste workflow.';
        else if (isGestor) hint = 'Nenhum visitante neste workflow ainda. Use "Novo visitante" para registrar a primeira visita.';
        else hint = 'Nenhum visitante atribuído a você neste workflow. Use "Novo visitante" para registrar uma primeira visita.';
      } else if (visibleCards.length === 0) {
        hint = 'Nenhum visitante corresponde aos filtros.';
      }
      boardContent = (
        <>
          {hint === null ? null : <p className="text-sm text-muted-foreground">{hint}</p>}
          <BoardColumns
            key={workflow.id}
            stages={stages}
            cards={visibleCards}
            totals={totals}
            filtered={filtered}
            now={now}
            canMove={!archived}
            pendingIds={board.pendingIds}
            onMove={(visitorId, stageId) => void board.move(visitorId, stageId)}
            onOpenVisitor={openVisitor}
          />
        </>
      );
    }

    content = (
      <div className="space-y-4">
        <WorkflowPicker workflows={workflowList} value={workflow.id} onChange={setWorkflowId} />
        {archived ? (
          <p className="rounded-md border bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
            Este workflow está arquivado. Os dados ficam disponíveis para consulta, mas ele não recebe visitantes novos e os
            cards não podem ser movidos.
          </p>
        ) : null}
        {boardReady ? (
          <BoardFilterBar
            filters={query}
            onChange={setFilters}
            onClear={clearFilters}
            tagOptions={tagOptions(catalog.data?.tags, cards)}
            overdueCount={overdueCount}
            responsibleOptions={isGestor ? responsibleOptions(assignable.data?.users, cards) : undefined}
          />
        ) : null}
        {boardContent}
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="Quadro"
        description="Registre a primeira visita e acompanhe cada pessoa pelas etapas de integração."
        actions={actions}
      />
      <div className="mt-6 min-w-0">{content}</div>
      <p className="sr-only" aria-live="polite">
        {board.announcement}
      </p>
      {board.moveError === null ? null : <MoveErrorToast error={board.moveError} onDismiss={board.dismissMoveError} />}
      {workflow === null ? null : (
        <VisitorDialog
          target={visitorTarget}
          workflow={workflow}
          stages={stages}
          tags={catalog.data?.tags}
          users={assignable.data?.users}
          onClose={() => setVisitorTarget(null)}
          onCreated={board.reload}
          onChanged={board.applyVisitor}
          onDeleted={() => {
            setVisitorTarget(null);
            board.reload();
          }}
        />
      )}
      <WorkflowConfigDialog
        open={workflowDialog !== null}
        mode={workflowDialog?.mode ?? 'create'}
        workflow={workflowDialog?.workflow ?? null}
        onClose={closeWorkflowDialog}
        onChanged={onWorkflowChanged}
      />
    </>
  );
}
