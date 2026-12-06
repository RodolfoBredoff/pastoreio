'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Settings } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { apiFetch } from './api';
import { VisitorCardDialog } from './visitor-card-dialog';
import { VisitorConfigDialog } from './visitor-config-dialog';
import {
  COLOR_CLASSES,
  daysInStage,
  isOverdue,
  type GroupOption,
  type Stage,
  type VisitorCard,
  type Workflow,
} from './visitor-types';

const SELECT_CLASS =
  'flex h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

interface BoardData {
  stages: Stage[];
  cards: VisitorCard[];
  canConfigure: boolean;
}

interface Props {
  /** Coordenador: configura workflows, vê todos os grupos */
  canConfigure: boolean;
  /** Líder/coordenador podem excluir visitantes; secretário não */
  canDeleteCards: boolean;
}

export function VisitorBoard({ canConfigure, canDeleteCards }: Props) {
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [workflowId, setWorkflowId] = useState('');
  const [board, setBoard] = useState<BoardData>({ stages: [], cards: [], canConfigure });
  const [groups, setGroups] = useState<GroupOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [search, setSearch] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<string | null>(null);

  const [cardDialog, setCardDialog] = useState<{ open: boolean; card: VisitorCard | null; stageId?: string }>({
    open: false,
    card: null,
  });
  const [configOpen, setConfigOpen] = useState(false);
  const [newWorkflowOpen, setNewWorkflowOpen] = useState(false);
  const [newWorkflowName, setNewWorkflowName] = useState('');
  const [useTemplate, setUseTemplate] = useState(true);
  const [creatingWorkflow, setCreatingWorkflow] = useState(false);

  const loadWorkflows = useCallback(async (preferId?: string) => {
    const list = await apiFetch<Workflow[]>('/api/visitor-workflows');
    setWorkflows(list);
    setWorkflowId((current) => {
      const wanted = preferId ?? current;
      return list.some((w) => w.id === wanted) ? wanted : (list[0]?.id ?? '');
    });
    return list;
  }, []);

  const loadBoard = useCallback(async (id: string) => {
    if (!id) {
      setBoard({ stages: [], cards: [], canConfigure });
      return;
    }
    const data = await apiFetch<BoardData>(`/api/visitor-workflows/${id}/board`);
    setBoard(data);
  }, [canConfigure]);

  useEffect(() => {
    (async () => {
      try {
        await loadWorkflows();
        if (canConfigure) {
          const g = await apiFetch<GroupOption[]>('/api/coordinator/groups').catch(() => []);
          setGroups(g.map((x) => ({ id: x.id, name: x.name })));
        }
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    })();
  }, [loadWorkflows, canConfigure]);

  useEffect(() => {
    loadBoard(workflowId).catch((e: Error) => setError(e.message));
  }, [workflowId, loadBoard]);

  const refresh = useCallback(async () => {
    try {
      await loadWorkflows();
      await loadBoard(workflowId);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [loadWorkflows, loadBoard, workflowId]);

  const currentWorkflow = workflows.find((w) => w.id === workflowId) ?? null;
  const stageById = useMemo(() => new Map(board.stages.map((s) => [s.id, s])), [board.stages]);

  const visibleCards = useMemo(() => {
    const term = search.trim().toLowerCase();
    return board.cards.filter((c) => {
      if (term && !c.full_name.toLowerCase().includes(term)) return false;
      if (onlyOverdue) {
        const stage = stageById.get(c.stage_id);
        return !!stage && isOverdue(stage, c);
      }
      return true;
    });
  }, [board.cards, search, onlyOverdue, stageById]);

  const overdueCount = useMemo(
    () => board.cards.filter((c) => {
      const stage = stageById.get(c.stage_id);
      return !!stage && isOverdue(stage, c);
    }).length,
    [board.cards, stageById]
  );

  async function moveCard(cardId: string, toStageId: string) {
    const card = board.cards.find((c) => c.id === cardId);
    if (!card || card.stage_id === toStageId) return;
    const previous = board.cards;
    // Atualização otimista; volta ao estado anterior se a API recusar
    setBoard((b) => ({
      ...b,
      cards: b.cards.map((c) =>
        c.id === cardId ? { ...c, stage_id: toStageId, stage_entered_at: new Date().toISOString() } : c
      ),
    }));
    try {
      await apiFetch(`/api/visitor-cards/${cardId}/move`, {
        method: 'POST',
        body: JSON.stringify({ stage_id: toStageId }),
      });
      setError('');
    } catch (e) {
      setBoard((b) => ({ ...b, cards: previous }));
      setError((e as Error).message);
    }
  }

  async function createWorkflow() {
    setCreatingWorkflow(true);
    setError('');
    try {
      const created = await apiFetch<Workflow>('/api/visitor-workflows', {
        method: 'POST',
        body: JSON.stringify({ name: newWorkflowName, useTemplate }),
      });
      setNewWorkflowOpen(false);
      setNewWorkflowName('');
      await loadWorkflows(created.id);
      if (!useTemplate) setConfigOpen(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreatingWorkflow(false);
    }
  }

  if (loading) return <p className="text-sm text-muted-foreground">Carregando...</p>;

  const newWorkflowDialog = (
    <Dialog open={newWorkflowOpen} onOpenChange={setNewWorkflowOpen}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Novo workflow</DialogTitle>
          <DialogDescription>Ex.: &quot;Integração de visitantes&quot;.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="nwf-name">Nome do workflow</Label>
            <Input id="nwf-name" value={newWorkflowName} onChange={(e) => setNewWorkflowName(e.target.value)} maxLength={100} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={useTemplate} onChange={(e) => setUseTemplate(e.target.checked)} />
            Começar com etapas sugeridas (você pode editar depois)
          </label>
          <Button type="button" onClick={createWorkflow} disabled={creatingWorkflow || !newWorkflowName.trim()}>
            Criar workflow
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  if (workflows.length === 0) {
    return (
      <div className="space-y-3">
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="rounded-lg border border-dashed p-8 text-center space-y-3">
          <p className="text-muted-foreground">
            {canConfigure
              ? 'Nenhum workflow criado. Crie o primeiro para começar a acompanhar os visitantes.'
              : 'Nenhum workflow disponível. Peça ao coordenador para criar um.'}
          </p>
          {canConfigure && (
            <Button type="button" onClick={() => setNewWorkflowOpen(true)}>
              <Plus className="h-4 w-4 mr-1" /> Novo workflow
            </Button>
          )}
        </div>
        {newWorkflowDialog}
      </div>
    );
  }

  const stages = board.stages;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Workflow"
          className={SELECT_CLASS}
          value={workflowId}
          onChange={(e) => setWorkflowId(e.target.value)}
        >
          {workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        {canConfigure && (
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setNewWorkflowOpen(true)}>
              <Plus className="h-4 w-4 mr-1" /> Workflow
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setConfigOpen(true)} disabled={!currentWorkflow}>
              <Settings className="h-4 w-4 mr-1" /> Configurar
            </Button>
          </>
        )}
        <div className="flex-1" />
        <Input
          aria-label="Buscar visitante"
          placeholder="Buscar por nome"
          className="w-44"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={onlyOverdue} onChange={(e) => setOnlyOverdue(e.target.checked)} />
          Atrasados ({overdueCount})
        </label>
        <Button type="button" size="sm" onClick={() => setCardDialog({ open: true, card: null })} disabled={stages.length === 0}>
          <Plus className="h-4 w-4 mr-1" /> Visitante
        </Button>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {stages.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          {canConfigure ? 'Este workflow ainda não tem etapas. Use "Configurar" para adicioná-las.' : 'Este workflow ainda não tem etapas. Peça ao coordenador para configurá-lo.'}
        </div>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-3">
          {stages.map((stage, stageIndex) => {
            const cards = visibleCards.filter((c) => c.stage_id === stage.id);
            const colors = COLOR_CLASSES[stage.color] ?? COLOR_CLASSES.slate;
            const prev = stages[stageIndex - 1];
            const next = stages[stageIndex + 1];
            return (
              <section
                key={stage.id}
                aria-label={`Etapa ${stage.name}`}
                data-testid={`column-${stage.id}`}
                className={`w-72 shrink-0 rounded-lg border bg-muted/30 flex flex-col ${dragOverStage === stage.id ? 'ring-2 ring-primary' : ''}`}
                onDragOver={(e) => {
                  if (!draggingId) return;
                  e.preventDefault();
                  setDragOverStage(stage.id);
                }}
                onDragLeave={() => setDragOverStage((s) => (s === stage.id ? null : s))}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = draggingId ?? e.dataTransfer.getData('text/plain');
                  setDragOverStage(null);
                  setDraggingId(null);
                  if (id) void moveCard(id, stage.id);
                }}
              >
                <header className={`flex items-center justify-between gap-2 rounded-t-lg px-3 py-2 ${colors.header}`}>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold truncate">{stage.name}</h2>
                    {stage.expected_days && stage.kind === 'open' && (
                      <p className="text-[11px] opacity-80">prazo {stage.expected_days} d</p>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-xs font-medium">{cards.length}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      aria-label={`Adicionar visitante em ${stage.name}`}
                      onClick={() => setCardDialog({ open: true, card: null, stageId: stage.id })}
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                  </div>
                </header>
                <ul className="p-2 space-y-2 min-h-16">
                  {cards.map((card) => {
                    const days = daysInStage(card.stage_entered_at);
                    const overdue = isOverdue(stage, card);
                    return (
                      <li
                        key={card.id}
                        draggable
                        data-testid={`card-${card.id}`}
                        onDragStart={(e) => {
                          setDraggingId(card.id);
                          e.dataTransfer.setData('text/plain', card.id);
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        onDragEnd={() => {
                          setDraggingId(null);
                          setDragOverStage(null);
                        }}
                        className={`rounded-md border bg-background p-2 shadow-sm cursor-grab ${overdue ? 'border-red-400' : ''}`}
                      >
                        <button
                          type="button"
                          className="w-full text-left"
                          onClick={() => setCardDialog({ open: true, card })}
                        >
                          <p className="text-sm font-medium truncate">{card.full_name}</p>
                          <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                            <span>{days === 0 ? 'hoje' : `${days} d na etapa`}</span>
                            {overdue && <Badge variant="destructive">Atrasado</Badge>}
                            {canConfigure && card.group_name && <span>· {card.group_name}</span>}
                          </div>
                        </button>
                        <div className="mt-1 flex justify-between">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            disabled={!prev}
                            aria-label={`Mover ${card.full_name} para etapa anterior`}
                            onClick={() => prev && moveCard(card.id, prev.id)}
                          >
                            <ChevronLeft className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            disabled={!next}
                            aria-label={`Mover ${card.full_name} para próxima etapa`}
                            onClick={() => next && moveCard(card.id, next.id)}
                          >
                            <ChevronRight className="h-4 w-4" />
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}

      {newWorkflowDialog}

      {currentWorkflow && (
        <>
          <VisitorCardDialog
            open={cardDialog.open}
            onOpenChange={(open) => setCardDialog((s) => ({ ...s, open }))}
            workflowId={currentWorkflow.id}
            stages={stages}
            card={cardDialog.card}
            defaultStageId={cardDialog.stageId}
            groups={groups}
            canChooseGroup={canConfigure}
            canDelete={canDeleteCards}
            onChanged={refresh}
          />
          {canConfigure && (
            <VisitorConfigDialog
              open={configOpen}
              onOpenChange={setConfigOpen}
              workflow={currentWorkflow}
              stages={stages}
              onChanged={refresh}
              onWorkflowRemoved={() => {
                setWorkflowId('');
                void loadWorkflows('');
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
