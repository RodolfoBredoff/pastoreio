import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api-client';
import { Button } from './button';
import { ConfirmDialog } from './confirm-dialog';
import { Dialog } from './dialog';
import { Input } from './input';

function DialogDemo({ onOpenChange }: { onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => {
    onOpenChange?.(next);
    setOpen(next);
  };
  return (
    <>
      <Button onClick={() => setOpen(true)}>Abrir</Button>
      <Dialog
        open={open}
        onOpenChange={change}
        title="Novo visitante"
        description="Preencha os dados da primeira visita."
        footer={<Button type="submit">Salvar</Button>}
      >
        <Input aria-label="Nome" />
      </Dialog>
    </>
  );
}

describe('Dialog', () => {
  it('fechado não renderiza nada; aberto tem nome, descrição e aria-modal', async () => {
    render(<DialogDemo />);
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Abrir' }));
    const dialog = screen.getByRole('dialog', { name: 'Novo visitante' });
    expect(dialog).toHaveAccessibleDescription('Preencha os dados da primeira visita.');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('open');
  });

  it('foca o primeiro campo ao abrir e devolve o foco ao botão ao fechar', async () => {
    render(<DialogDemo />);
    const trigger = screen.getByRole('button', { name: 'Abrir' });
    await userEvent.click(trigger);
    expect(screen.getByRole('textbox', { name: 'Nome' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('Esc fecha', async () => {
    const onOpenChange = vi.fn();
    render(<DialogDemo onOpenChange={onOpenChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Abrir' }));
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Tab e Shift+Tab ficam presos dentro do diálogo', async () => {
    render(<DialogDemo />);
    await userEvent.click(screen.getByRole('button', { name: 'Abrir' }));
    const name = screen.getByRole('textbox', { name: 'Nome' });
    const close = screen.getByRole('button', { name: 'Fechar' });
    expect(name).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Salvar' })).toHaveFocus();
    await userEvent.tab();
    expect(close).toHaveFocus();
    await userEvent.tab();
    expect(name).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(close).toHaveFocus();
  });
});

describe('ConfirmDialog', () => {
  function ConfirmDemo({ onConfirm }: { onConfirm: () => Promise<void> }) {
    const [open, setOpen] = useState(true);
    return (
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Excluir visitante?"
        description="As anotações e o histórico também serão excluídos."
        confirmLabel="Excluir"
        isDestructive
        onConfirm={onConfirm}
      />
    );
  }

  it('é um alertdialog com foco inicial em Cancelar', () => {
    render(<ConfirmDemo onConfirm={async () => {}} />);
    const dialog = screen.getByRole('alertdialog', { name: 'Excluir visitante?' });
    expect(dialog).toHaveAccessibleDescription('As anotações e o histórico também serão excluídos.');
    expect(screen.getByRole('button', { name: 'Cancelar' })).toHaveFocus();
  });

  it('confirmar chama onConfirm e fecha', async () => {
    const onConfirm = vi.fn(async () => {});
    render(<ConfirmDemo onConfirm={onConfirm} />);
    await userEvent.click(screen.getByRole('button', { name: 'Excluir' }));
    expect(onConfirm).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('erro em onConfirm mantém aberto e mostra a mensagem da API', async () => {
    render(
      <ConfirmDemo
        onConfirm={async () => {
          throw new ApiError(403, 'Você não tem permissão para executar esta ação.');
        }}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Excluir' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Você não tem permissão para executar esta ação.');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('Cancelar e Esc fecham sem confirmar', async () => {
    const onConfirm = vi.fn(async () => {});
    const { unmount } = render(<ConfirmDemo onConfirm={onConfirm} />);
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    unmount();

    render(<ConfirmDemo onConfirm={onConfirm} />);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
