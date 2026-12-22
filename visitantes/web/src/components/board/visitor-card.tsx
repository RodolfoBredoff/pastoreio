// Card de um visitante no quadro (Req. 7.1, 7.4, 8.6, 10.2, 10.4, 10.8).
//
// - Nome (botão que abre o visitante), dias na etapa e selo "Atrasado", calculados com o relógio da
//   tela (`daysInStage` e `isOverdue` do shared, o mesmo instante do filtro "Somente atrasados").
// - Tags com a cor da paleta, Responsável e telefone com o link do WhatsApp (`whatsappLink`; sem
//   link quando o telefone não forma um número válido), aberto em outra aba.
// - Botões ← → para a etapa anterior e a próxima, que funcionam com toque e teclado. Nas pontas o
//   botão fica desabilitado. Durante a movimentação os botões ficam com `aria-disabled` (e não
//   `disabled`) para não perderem o foco.
// - Arrastável (HTML5 nativo) quando o quadro permite mover.
//
// Um card que muda de coluna é montado de novo. Se a movimentação veio dos botões, o foco volta para
// o botão da mesma direção no lugar novo (ou para outro botão do card), em vez de cair no `<body>`.
import { useEffect, useRef, type DragEvent } from 'react';
import { daysInStage, isOverdue } from '@visitantes/shared/overdue';
import { whatsappLink } from '@visitantes/shared/whatsapp';
import { cn } from '../../lib/cn';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { IconChevronLeft, IconChevronRight, IconMessage, IconUser } from './board-icons';
import { daysInStageLabel, formatPhone } from './format';
import { TagBadge } from './tag-badge';
import type { CardJson, StageJson } from './types';

export type MoveDirection = 'prev' | 'next';

export type VisitorCardProps = {
  card: CardJson;
  stage: StageJson;
  prev: StageJson | undefined;
  next: StageJson | undefined;
  now: Date;
  /** Falso no workflow arquivado: sem botões e sem arrastar. */
  canMove: boolean;
  pending: boolean;
  dragging: boolean;
  /** Direção do botão a focar ao montar (pedido do quadro depois de mover pelos botões). */
  focusDirection: MoveDirection | null;
  onOpen: (visitorId: string) => void;
  onMove: (visitorId: string, stageId: string, direction: MoveDirection) => void;
  onDragStart: (visitorId: string) => void;
  onDragEnd: () => void;
};

export function VisitorCard({
  card,
  stage,
  prev,
  next,
  now,
  canMove,
  pending,
  dragging,
  focusDirection,
  onOpen,
  onMove,
  onDragStart,
  onDragEnd,
}: VisitorCardProps) {
  const rootRef = useRef<HTMLLIElement>(null);
  const enteredAt = new Date(card.stage_entered_at);
  const overdue = isOverdue({ kind: stage.kind, expectedDays: stage.expected_days }, enteredAt, now);
  const days = daysInStage(enteredAt, now);
  const link = card.phone === null ? null : whatsappLink(card.phone);
  const draggable = canMove && !pending;

  useEffect(() => {
    if (focusDirection === null) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const root = rootRef.current;
    if (root === null) return;
    const target =
      root.querySelector<HTMLElement>(`[data-move="${focusDirection}"]:not(:disabled)`) ??
      root.querySelector<HTMLElement>('[data-move]:not(:disabled)') ??
      root.querySelector<HTMLElement>('[data-open]');
    target?.focus();
    // Só ao montar (dependências vazias de propósito): o card monta de novo quando muda de coluna.
  }, []);

  const handleDragStart = (e: DragEvent<HTMLLIElement>) => {
    if (!draggable) {
      e.preventDefault();
      return;
    }
    if (e.dataTransfer) {
      e.dataTransfer.setData('text/plain', card.id);
      e.dataTransfer.effectAllowed = 'move';
    }
    onDragStart(card.id);
  };

  const moveButton = (direction: MoveDirection, target: StageJson | undefined) => {
    const label =
      target === undefined
        ? `${card.full_name} já está na ${direction === 'prev' ? 'primeira' : 'última'} etapa`
        : `Mover ${card.full_name} para ${target.name}`;
    return (
      <Button
        variant="ghost"
        size="sm"
        data-move={direction}
        disabled={target === undefined}
        aria-disabled={pending || undefined}
        aria-label={label}
        title={target === undefined ? undefined : `Mover para ${target.name}`}
        className={cn(
          'min-w-0 max-w-[48%] px-2 aria-disabled:cursor-wait aria-disabled:opacity-50',
          direction === 'next' && 'ml-auto',
        )}
        onClick={() => {
          if (target !== undefined && !pending) onMove(card.id, target.id, direction);
        }}
      >
        {direction === 'prev' ? <IconChevronLeft /> : null}
        {target === undefined ? null : <span className="truncate">{target.name}</span>}
        {direction === 'next' ? <IconChevronRight /> : null}
      </Button>
    );
  };

  return (
    <li
      ref={rootRef}
      data-visitor-id={card.id}
      draggable={draggable}
      aria-busy={pending || undefined}
      onDragStart={handleDragStart}
      onDragEnd={onDragEnd}
      className={cn(
        'rounded-md border bg-card p-3 text-card-foreground shadow-xs transition-opacity',
        draggable && 'cursor-grab active:cursor-grabbing',
        overdue && 'border-red-300',
        (dragging || pending) && 'opacity-60',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          data-open
          className="min-w-0 break-words rounded-sm text-left text-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => onOpen(card.id)}
        >
          {card.full_name}
        </button>
        {overdue ? (
          <Badge variant="destructive" className="shrink-0">
            Atrasado
          </Badge>
        ) : null}
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">{daysInStageLabel(days)}</p>

      {card.tags.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {card.tags.map((tag) => (
            <TagBadge key={tag.id} tag={tag} />
          ))}
        </div>
      ) : null}

      <div className="mt-2 space-y-1 text-xs">
        {card.phone === null ? null : (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="tabular-nums">{formatPhone(card.phone)}</span>
            {link === null ? null : (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                draggable={false}
                aria-label={`WhatsApp de ${card.full_name} (abre em outra aba)`}
                className="inline-flex items-center gap-1 rounded-sm font-medium text-green-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <IconMessage className="size-3.5" />
                WhatsApp
              </a>
            )}
          </p>
        )}
        <p className="flex min-w-0 items-center gap-1 text-muted-foreground" title="Responsável">
          <IconUser className="size-3.5 shrink-0" />
          <span className="sr-only">Responsável: </span>
          <span className="truncate">{card.responsible_name ?? 'Sem responsável'}</span>
        </p>
      </div>

      {canMove ? (
        <div className="mt-2 flex items-center gap-1 border-t pt-2">
          {moveButton('prev', prev)}
          {moveButton('next', next)}
        </div>
      ) : null}
    </li>
  );
}
