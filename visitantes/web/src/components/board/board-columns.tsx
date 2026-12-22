// Colunas do quadro, uma por etapa e na ordem das etapas, com a cor e a contagem de cada uma
// (Req. 10.1, 10.3, 10.4).
//
// Arrastar e soltar: HTML5 nativo, como na v1 (sem biblioteca). O card guarda o id em
// `dataTransfer` (o Firefox só começa o arraste com algum dado) e o quadro guarda qual card está
// sendo arrastado; a coluna só aceita o arraste de um card deste quadro e de outra etapa. No celular
// o arraste nativo não funciona bem com toque; lá os botões ← → do card são o caminho principal.
//
// Acessibilidade: cada coluna é uma região com o nome da etapa no `<h2>` e os cards numa lista com o
// mesmo nome. A contagem fica fora do título.
import { useEffect, useId, useMemo, useState, type DragEvent } from 'react';
import { cn } from '../../lib/cn';
import { colorClasses } from './colors';
import type { CardJson, StageJson } from './types';
import { VisitorCard, type MoveDirection } from './visitor-card';

export type BoardColumnsProps = {
  stages: readonly StageJson[];
  /** Cards depois dos filtros, na ordem da API. */
  cards: readonly CardJson[];
  /** Cards de cada etapa sem os filtros, para mostrar "2 de 5" quando há filtro. */
  totals: ReadonlyMap<string, number>;
  filtered: boolean;
  now: Date;
  /** Falso no workflow arquivado. */
  canMove: boolean;
  pendingIds: ReadonlySet<string>;
  onMove: (visitorId: string, stageId: string) => void;
  onOpenVisitor: (visitorId: string) => void;
};

function stageHint(stage: StageJson): string | null {
  if (stage.kind === 'done') return 'Concluído';
  if (stage.kind === 'dropped') return 'Encerrado';
  if (stage.expected_days === null) return null;
  return `Prazo: ${stage.expected_days} ${stage.expected_days === 1 ? 'dia' : 'dias'}`;
}

export function BoardColumns({
  stages,
  cards,
  totals,
  filtered,
  now,
  canMove,
  pendingIds,
  onMove,
  onOpenVisitor,
}: BoardColumnsProps) {
  const baseId = useId();
  const [dragging, setDragging] = useState<{ visitorId: string; stageId: string } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ visitorId: string; direction: MoveDirection } | null>(null);

  // O pedido de foco vale até a movimentação terminar: o card monta de novo na coluna nova e, se a
  // API recusar, de novo na antiga. Depois disso, não deve puxar o foco numa remontagem qualquer
  // (por exemplo, ao limpar os filtros).
  useEffect(() => {
    if (focusRequest !== null && !pendingIds.has(focusRequest.visitorId)) setFocusRequest(null);
  }, [focusRequest, pendingIds]);

  const cardsByStage = useMemo(() => {
    const map = new Map<string, CardJson[]>();
    for (const card of cards) {
      const list = map.get(card.stage_id);
      if (list === undefined) map.set(card.stage_id, [card]);
      else list.push(card);
    }
    return map;
  }, [cards]);

  const endDrag = () => {
    setDragging(null);
    setDropTarget(null);
  };

  const accepts = (stageId: string) => canMove && dragging !== null && dragging.stageId !== stageId;

  const onDragOver = (e: DragEvent<HTMLElement>, stageId: string) => {
    if (!accepts(stageId)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    if (dropTarget !== stageId) setDropTarget(stageId);
  };

  const onDragLeave = (e: DragEvent<HTMLElement>, stageId: string) => {
    const next = e.relatedTarget;
    if (next instanceof Node && e.currentTarget.contains(next)) return;
    setDropTarget((current) => (current === stageId ? null : current));
  };

  const onDrop = (e: DragEvent<HTMLElement>, stageId: string) => {
    if (dragging === null) return;
    e.preventDefault();
    const { visitorId } = dragging;
    const ok = accepts(stageId);
    endDrag();
    if (ok) onMove(visitorId, stageId);
  };

  // `relative` no contêiner que rola: os `sr-only` (position: absolute) da contagem e do card são
  // posicionados em relação ao ancestral posicionado mais próximo. Sem um aqui, o recorte do
  // `overflow-x-auto` não vale para eles e eles alargam a página (rolagem horizontal no celular e no
  // desktop, e diálogos centralizados fora da tela no celular).
  return (
    <div className="relative overflow-x-auto pb-3">
      <div className="flex w-max gap-3">
        {stages.map((stage, index) => {
          const headingId = `${baseId}-etapa-${index}`;
          const stageCards = cardsByStage.get(stage.id) ?? [];
          const total = totals.get(stage.id) ?? 0;
          const showTotal = filtered && stageCards.length !== total;
          const hint = stageHint(stage);
          const prev = stages[index - 1];
          const next = stages[index + 1];
          const isTarget = dropTarget === stage.id;
          return (
            <section
              key={stage.id}
              aria-labelledby={headingId}
              data-stage-id={stage.id}
              onDragOver={(e) => onDragOver(e, stage.id)}
              onDragLeave={(e) => onDragLeave(e, stage.id)}
              onDrop={(e) => onDrop(e, stage.id)}
              className={cn(
                'flex w-[280px] shrink-0 flex-col rounded-lg border bg-muted/40 transition-shadow',
                isTarget && 'ring-2 ring-primary',
              )}
            >
              <div className={cn('flex items-start justify-between gap-2 rounded-t-lg px-3 py-2', colorClasses(stage.color).header)}>
                <div className="min-w-0">
                  <h2 id={headingId} className="truncate text-sm font-semibold">
                    {stage.name}
                  </h2>
                  {hint === null ? null : <p className="text-[11px] opacity-80">{hint}</p>}
                </div>
                <span className="shrink-0 rounded-full bg-background/70 px-2 py-0.5 text-xs font-semibold tabular-nums">
                  {showTotal ? `${stageCards.length} de ${total}` : stageCards.length}
                  <span className="sr-only">{(showTotal ? total : stageCards.length) === 1 ? ' visitante' : ' visitantes'}</span>
                </span>
              </div>
              {stageCards.length === 0 ? (
                <p className="m-2 rounded-md border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
                  {isTarget ? 'Solte aqui' : 'Nenhum visitante'}
                </p>
              ) : (
                <ul aria-labelledby={headingId} className="space-y-2 p-2">
                  {stageCards.map((card) => (
                    <VisitorCard
                      key={card.id}
                      card={card}
                      stage={stage}
                      prev={prev}
                      next={next}
                      now={now}
                      canMove={canMove}
                      pending={pendingIds.has(card.id)}
                      dragging={dragging?.visitorId === card.id}
                      focusDirection={focusRequest?.visitorId === card.id ? focusRequest.direction : null}
                      onOpen={onOpenVisitor}
                      onMove={(visitorId, stageId, direction) => {
                        setFocusRequest({ visitorId, direction });
                        onMove(visitorId, stageId);
                      }}
                      onDragStart={(visitorId) => {
                        setFocusRequest(null);
                        setDragging({ visitorId, stageId: stage.id });
                      }}
                      onDragEnd={endDrag}
                    />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
