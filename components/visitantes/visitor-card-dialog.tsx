'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { WhatsAppButton } from '@/components/pessoas/whatsapp-button';
import { apiFetch } from './api';
import { formatDateBR, type CardEvent, type GroupOption, type Stage, type VisitorCard } from './visitor-types';

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

function todayISO(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflowId: string;
  stages: Stage[];
  /** Card existente (edição/detalhe) ou null para registrar novo visitante */
  card: VisitorCard | null;
  /** Etapa inicial sugerida ao criar (ex.: clique em "+" de uma coluna) */
  defaultStageId?: string;
  groups: GroupOption[];
  /** Coordenador escolhe o grupo; líder/secretário usam o próprio grupo */
  canChooseGroup: boolean;
  canDelete: boolean;
  onChanged: () => void;
}

export function VisitorCardDialog({
  open,
  onOpenChange,
  workflowId,
  stages,
  card,
  defaultStageId,
  groups,
  canChooseGroup,
  canDelete,
  onChanged,
}: Props) {
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [firstVisit, setFirstVisit] = useState(todayISO());
  const [invitedBy, setInvitedBy] = useState('');
  const [notes, setNotes] = useState('');
  const [groupId, setGroupId] = useState('');
  const [stageId, setStageId] = useState('');
  const [events, setEvents] = useState<CardEvent[]>([]);
  const [newNote, setNewNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError('');
    setNewNote('');
    setEvents([]);
    if (card) {
      setFullName(card.full_name);
      setPhone(card.phone ?? '');
      setFirstVisit(card.first_visit_date);
      setInvitedBy(card.invited_by ?? '');
      setNotes(card.notes ?? '');
      setGroupId(card.group_id ?? '');
      setStageId(card.stage_id);
      apiFetch<{ events: CardEvent[] }>(`/api/visitor-cards/${card.id}`)
        .then((d) => setEvents(d.events))
        .catch((e: Error) => setError(e.message));
    } else {
      setFullName('');
      setPhone('');
      setFirstVisit(todayISO());
      setInvitedBy('');
      setNotes('');
      setGroupId('');
      setStageId(defaultStageId ?? stages[0]?.id ?? '');
    }
  }, [open, card, defaultStageId, stages]);

  async function reloadEvents() {
    if (!card) return;
    const d = await apiFetch<{ events: CardEvent[] }>(`/api/visitor-cards/${card.id}`);
    setEvents(d.events);
  }

  async function handleSave() {
    setSaving(true);
    setError('');
    try {
      if (card) {
        await apiFetch(`/api/visitor-cards/${card.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            full_name: fullName,
            phone,
            first_visit_date: firstVisit,
            invited_by: invitedBy,
            notes,
            ...(canChooseGroup ? { group_id: groupId || null } : {}),
          }),
        });
        if (stageId && stageId !== card.stage_id) {
          await apiFetch(`/api/visitor-cards/${card.id}/move`, {
            method: 'POST',
            body: JSON.stringify({ stage_id: stageId }),
          });
        }
      } else {
        await apiFetch(`/api/visitor-workflows/${workflowId}/cards`, {
          method: 'POST',
          body: JSON.stringify({
            full_name: fullName,
            phone,
            first_visit_date: firstVisit,
            invited_by: invitedBy,
            notes,
            stage_id: stageId || undefined,
            ...(canChooseGroup ? { group_id: groupId || null } : {}),
          }),
        });
      }
      onChanged();
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleAddNote() {
    if (!card || !newNote.trim()) return;
    setError('');
    try {
      await apiFetch(`/api/visitor-cards/${card.id}/notes`, {
        method: 'POST',
        body: JSON.stringify({ note: newNote }),
      });
      setNewNote('');
      await reloadEvents();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function handleDelete() {
    if (!card) return;
    try {
      await apiFetch(`/api/visitor-cards/${card.id}`, { method: 'DELETE' });
      setConfirmDelete(false);
      onChanged();
      onOpenChange(false);
    } catch (e) {
      setConfirmDelete(false);
      setError((e as Error).message);
    }
  }

  function describeEvent(ev: CardEvent): string {
    if (ev.type === 'created') return `Registrado em "${ev.to_stage_name ?? ''}"`;
    if (ev.type === 'moved') return `Movido de "${ev.from_stage_name ?? '?'}" para "${ev.to_stage_name ?? '?'}"`;
    if (ev.type === 'edited') return 'Dados editados';
    return ev.note ?? '';
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{card ? card.full_name : 'Novo visitante'}</DialogTitle>
            <DialogDescription>
              {card ? 'Dados, etapa e histórico do visitante.' : 'Registre a primeira visita para acompanhar o fluxo.'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="vc-name">Nome *</Label>
              <Input id="vc-name" value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={255} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="vc-phone">Telefone</Label>
                <Input id="vc-phone" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="vc-date">Primeira visita</Label>
                <Input id="vc-date" type="date" value={firstVisit} onChange={(e) => setFirstVisit(e.target.value)} />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="vc-invited">Convidado por / origem</Label>
              <Input id="vc-invited" value={invitedBy} onChange={(e) => setInvitedBy(e.target.value)} maxLength={255} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="vc-stage">Etapa</Label>
                <select id="vc-stage" className={SELECT_CLASS} value={stageId} onChange={(e) => setStageId(e.target.value)}>
                  {stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              {canChooseGroup && (
                <div className="space-y-1">
                  <Label htmlFor="vc-group">Grupo</Label>
                  <select id="vc-group" className={SELECT_CLASS} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                    <option value="">Sem grupo</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor="vc-notes">Observações</Label>
              <Textarea id="vc-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} />
            </div>

            {card && (
              <div className="space-y-2 border-t pt-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Histórico</h3>
                  {card.phone && <WhatsAppButton phone={card.phone} name={card.full_name} />}
                </div>
                <div className="flex gap-2">
                  <Input
                    aria-label="Nova anotação"
                    placeholder="Anotar contato, conversa..."
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                    maxLength={2000}
                  />
                  <Button type="button" variant="outline" onClick={handleAddNote} disabled={!newNote.trim()}>
                    Anotar
                  </Button>
                </div>
                <ul className="space-y-1.5 max-h-48 overflow-y-auto">
                  {events.map((ev) => (
                    <li key={ev.id} className="text-sm border-l-2 pl-2">
                      <p>{describeEvent(ev)}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatDateBR(ev.created_at)}
                        {ev.created_by_name ? ` · ${ev.created_by_name}` : ''}
                      </p>
                    </li>
                  ))}
                  {events.length === 0 && <li className="text-xs text-muted-foreground">Sem registros.</li>}
                </ul>
              </div>
            )}

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>

          <DialogFooter className="gap-2 sm:justify-between">
            {card && canDelete ? (
              <Button type="button" variant="outline" className="text-destructive" onClick={() => setConfirmDelete(true)}>
                Excluir
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancelar
              </Button>
              <Button type="button" onClick={handleSave} disabled={saving || !fullName.trim() || !stageId}>
                {saving ? 'Salvando...' : 'Salvar'}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Excluir visitante?"
        description="O visitante e todo o histórico dele neste workflow serão removidos. Esta ação não pode ser desfeita."
        confirmLabel="Excluir"
        isDestructive
        onConfirm={handleDelete}
      />
    </>
  );
}
