// Colunas do quadro isoladas: abrir o visitante pelo card e botões de mover.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BoardColumns, type BoardColumnsProps } from './board-columns';
import { ANA, CARLA, STAGES } from './test-fixtures';

function renderColumns(props: Partial<BoardColumnsProps> = {}) {
  const onMove = vi.fn();
  const onOpenVisitor = vi.fn();
  render(
    <BoardColumns
      stages={STAGES}
      cards={[ANA, CARLA]}
      totals={new Map([
        ['s1', 1],
        ['s2', 1],
      ])}
      filtered={false}
      now={new Date()}
      canMove
      pendingIds={new Set()}
      onMove={onMove}
      onOpenVisitor={onOpenVisitor}
      {...props}
    />,
  );
  return { onMove, onOpenVisitor };
}

describe('BoardColumns', () => {
  it('clicar no nome chama onOpenVisitor com o id', async () => {
    const { onOpenVisitor } = renderColumns();
    await userEvent.click(screen.getByRole('button', { name: 'Ana Souza' }));
    expect(onOpenVisitor).toHaveBeenCalledWith('v-ana');
  });

  it('os botões pedem a etapa vizinha e funcionam pelo teclado', async () => {
    const { onMove } = renderColumns();
    const user = userEvent.setup();
    screen.getByRole('button', { name: 'Mover Carla Dias para Primeira visita' }).focus();
    await user.keyboard('{Enter}');
    expect(onMove).toHaveBeenLastCalledWith('v-carla', 's1');
    await user.click(screen.getByRole('button', { name: 'Mover Carla Dias para Integrado' }));
    expect(onMove).toHaveBeenLastCalledWith('v-carla', 's3');
  });

  it('card em movimentação não chama onMove de novo e não é arrastável', async () => {
    const { onMove } = renderColumns({ pendingIds: new Set(['v-ana']) });
    const button = screen.getByRole('button', { name: 'Mover Ana Souza para Contato feito' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button);
    expect(onMove).not.toHaveBeenCalled();
    expect(button.closest('li')).toHaveAttribute('draggable', 'false');
  });

  it('sem permissão de mover (arquivado), não há botões e o card não é arrastável', () => {
    renderColumns({ canMove: false });
    expect(screen.queryByRole('button', { name: /^Mover / })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ana Souza' }).closest('li')).toHaveAttribute('draggable', 'false');
  });

  it('o quadro rola na horizontal dentro do próprio contêiner, com colunas de 280 px', () => {
    renderColumns();
    const region = screen.getByRole('region', { name: 'Primeira visita' });
    expect(region).toHaveClass('w-[280px]', 'shrink-0');
    expect(region.parentElement?.parentElement).toHaveClass('overflow-x-auto');
  });
  it('o contêiner que rola é posicionado, para os sr-only (absolute) ficarem dentro do recorte', () => {
    // O jsdom não faz layout; a conferência real da largura da página é scripts/check-layout.mjs.
    renderColumns();
    const scroller = screen.getByRole('region', { name: 'Primeira visita' }).parentElement?.parentElement;
    expect(scroller).toHaveClass('overflow-x-auto', 'relative');
    const srOnly = scroller?.querySelectorAll('.sr-only') ?? [];
    expect(srOnly.length).toBeGreaterThan(0);
  });
});
