'use client';

import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { apiFetch } from './api';
import { COLOR_OPTIONS, KIND_LABELS, type Stage, type StageKind, type Workflow } from './visitor-types';

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-input bg-transparent px-2 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

interface StageRowProps {
  stage: Stage;
  isFirst: boolean;
  isLast: boolean;
  onSave: (stage: Stage, patch: Partial<Pick<Stage, 'name' | 'color' | 'expected_days' | 'kind'>>) => Promise<void>;
  onMove: (stage: Stage, direction: -1 | 1) => void;
  onDelete: (stage: Stage) => void;
}

function StageRow({ stage, isFirst, isLast, onSave, onMove, onDelete }: StageRowProps) {
  const [name, setName] = useState(stage.name);
  const [color, setColor] = useState(stage.color);
  const [days, setDays] = useState(stage.expected_days ? String(stage.expected_days) : '');
  const [kind, setKind] = useState<StageKind>(stage.kind);

  useEffect(() => {
    setName(stage.name);
    setColor(stage.color);
    setDays(stage.expected_days ? String(stage.expected_days) : '');
    setKind(stage.kind);
  }, [stage]);

  const dirty =
    name !== stage.name ||
    color !== stage.color ||
    days !== (stage.expected_days ? String(stage.expected_days) : '') ||
    kind !== stage.kind;

  return (
    <li className="rounded-md border p-2 space-y-2" data-testid="stage-row">
      <div className="flex gap-2">
        <Input aria-label="Nome da etapa" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
        <Button type="button" variant="outline" size="icon" aria-label="Mover etapa para cima" disabled={isFirst} onClick={() => onMove(stage, -1)}>
          <ArrowUp className="h-4 w-4" />
        </Button>
        <Button type="button" variant="outline" size="icon" aria-label="Mover etapa para baixo" disabled={isLast} onClick={() => onMove(stage, 1)}>
          <ArrowDown className="h-4 w-4" />
        </Button>
        <Button type="button" variant="outline" size="icon" aria-label="Excluir etapa" onClick={() => onDelete(stage)}>
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <select aria-label="Cor da etapa" className={SELECT_CLASS} value={color} onChange={(e) => setColor(e.target.value)}>
          {COLOR_OPTIONS.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        <Input
          aria-label="Prazo esperado (dias)"
          placeholder="Prazo (dias)"
          inputMode="numeric"
          value={days}
          onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))}
        />
        <select aria-label="Tipo da etapa" className={SELECT_CLASS} value={kind} onChange={(e) => setKind(e.target.value as StageKind)}>
          {(Object.keys(KIND_LABELS) as StageKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </div>
      {dirty && (
        <Button
          type="button"
          size="sm"
          onClick={() => onSave(stage, { name, color, kind, expected_days: days ? Number(days) : null })}
        >
          Salvar etapa
        </Button>
      )}
    </li>
  );
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflow: Workflow;
  stages: Stage[];
  onChanged: () => void;
  /** Chamado quando o workflow deixa de existir (excluído/arquivado) */
  onWorkflowRemoved: () => void;
}

export function VisitorConfigDialog({ open, onOpenChange, workflow, stages, onChanged, onWorkflowRemoved }: Props) {
  const [name, setName] = useState(workflow.name);
  const [newStage, setNewStage] = useState('');
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<Stage | null>(null);
  const [moveTo, setMoveTo] = useState('');
  const [needsMove, setNeedsMove] = useState(false);
  const [confirmWorkflow, setConfirmWorkflow] = useState(false);

  useEffect(() => {
    if (open) {
      setName(workflow.name);
      setError('');
    }
  }, [open, workflow.name]);

  async function run(action: () => Promise<unknown>) {
    setError('');
    try {
      await action();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const base = `/api/visitor-workflows/${workflow.id}`;

  const renameWorkflow = () =>
    run(() => apiFetch(base, { method: 'PATCH', body: JSON.stringify({ name }) }));

  const addStage = () =>
    run(async () => {
      await apiFetch(`${base}/stages`, { method: 'POST', body: JSON.stringify({ name: newStage }) });
      setNewStage('');
    });

  const saveStage: StageRowProps['onSave'] = (stage, patch) =>
    run(() => apiFetch(`${base}/stages/${stage.id}`, { method: 'PATCH', body: JSON.stringify(patch) }));

  const moveStage: StageRowProps['onMove'] = (stage, direction) => {
    const ids = stages.map((s) => s.id);
    const idx = ids.indexOf(stage.id);
    const target = idx + direction;
    if (target < 0 || target >= ids.length) return;
    [ids[idx], ids[target]] = [ids[target], ids[idx]];
    void run(() => apiFetch(`${base}/stages/order`, { method: 'PUT', body: JSON.stringify({ stage_ids: ids }) }));
  };

  async function tryDeleteStage(stage: Stage, target?: string) {
    setError('');
    try {
      const qs = target ? `?move_to=${encodeURIComponent(target)}` : '';
      await apiFetch(`${base}/stages/${stage.id}${qs}`, { method: 'DELETE' });
      setDeleting(null);
      setNeedsMove(false);
      setMoveTo('');
      onChanged();
    } catch (e) {
      const message = (e as Error).message;
      if (message.includes('Escolha para qual etapa')) {
        setDeleting(stage);
        setNeedsMove(true);
        setMoveTo(stages.find((s) => s.id !== stage.id)?.id ?? '');
        setError('');
      } else {
        setDeleting(null);
        setError(message);
      }
    }
  }

  async function removeWorkflow() {
    setConfirmWorkflow(false);
    try {
      await apiFetch(base, { method: 'DELETE' });
      onOpenChange(false);
      onWorkflowRemoved();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Configurar workflow</DialogTitle>
            <DialogDescription>Defina as etapas (colunas) pelas quais o visitante passa na integração.</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="wf-name">Nome do workflow</Label>
              <div className="flex gap-2">
                <Input id="wf-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
                <Button type="button" variant="outline" onClick={renameWorkflow} disabled={!name.trim() || name === workflow.name}>
                  Renomear
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold">Etapas</h3>
              <ul className="space-y-2">
                {stages.map((s, i) => (
                  <StageRow
                    key={s.id}
                    stage={s}
                    isFirst={i === 0}
                    isLast={i === stages.length - 1}
                    onSave={saveStage}
                    onMove={moveStage}
                    onDelete={(st) => tryDeleteStage(st)}
                  />
                ))}
                {stages.length === 0 && <li className="text-sm text-muted-foreground">Nenhuma etapa ainda.</li>}
              </ul>
              <div className="flex gap-2">
                <Input
                  aria-label="Nome da nova etapa"
                  placeholder="Nova etapa"
                  value={newStage}
                  onChange={(e) => setNewStage(e.target.value)}
                  maxLength={60}
                />
                <Button type="button" onClick={addStage} disabled={!newStage.trim()}>
                  Adicionar
                </Button>
              </div>
            </div>

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}

            <div className="border-t pt-3">
              <Button type="button" variant="outline" className="text-destructive" onClick={() => setConfirmWorkflow(true)}>
                Excluir / arquivar workflow
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Etapa com visitantes: escolher destino */}
      <Dialog
        open={needsMove && !!deleting}
        onOpenChange={(o) => {
          if (!o) {
            setNeedsMove(false);
            setDeleting(null);
          }
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Mover visitantes</DialogTitle>
            <DialogDescription>
              A etapa &quot;{deleting?.name}&quot; tem visitantes. Escolha para qual etapa movê-los antes de excluir.
            </DialogDescription>
          </DialogHeader>
          <select aria-label="Etapa de destino" className={SELECT_CLASS} value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
            {stages
              .filter((s) => s.id !== deleting?.id)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </select>
          <Button type="button" disabled={!moveTo} onClick={() => deleting && tryDeleteStage(deleting, moveTo)}>
            Mover e excluir etapa
          </Button>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmWorkflow}
        onOpenChange={setConfirmWorkflow}
        title="Excluir este workflow?"
        description={
          (workflow.card_count ?? 0) > 0
            ? 'Este workflow tem visitantes, por isso será arquivado (some da lista, mas os dados são mantidos).'
            : 'Este workflow não tem visitantes e será excluído definitivamente.'
        }
        confirmLabel="Confirmar"
        isDestructive
        onConfirm={removeWorkflow}
      />
    </>
  );
}
