// Exclusão de uma etapa (Req. 5.9, 5.10), em dois passos no mesmo diálogo:
//  1. Confirmação. Exclui sem destino (`DELETE .../stages/:stageId`).
//  2. Se a API responder 409 (a etapa tem visitantes), mostra a mensagem dela, que traz a quantidade
//     ("Esta etapa tem N visitante(s). Escolha para qual etapa movê-los."), e pede a etapa de destino
//     entre as outras do workflow. Repete com `?move_to=<destino>`.
// Sem outra etapa para onde mover, só explica que é preciso criar uma antes.
// Erros ficam no diálogo, que continua aberto. Enquanto grava, Esc e Cancelar não fecham.
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, errorMessage } from '../../api-client';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Label } from '../ui/input';
import { Select } from '../ui/select';
import { FormAlert } from './form-errors';
import type { StageJson } from './types';

export const DELETE_STAGE_MESSAGES = {
  chooseDestination: 'Escolha a etapa de destino',
  noDestination: 'Não há outra etapa para onde movê-los. Crie outra etapa antes de excluir esta.',
} as const;

export type DeleteStageDialogProps = {
  stage: StageJson;
  /** Etapas que podem receber os visitantes (as outras do workflow, em ordem). */
  destinations: readonly StageJson[];
  onCancel: () => void;
  /** Exclui a etapa; `moveTo` é o destino dos visitantes. Rejeita com `ApiError` (409 se tem visitantes). */
  onConfirm: (moveTo: string | null) => Promise<void>;
};

type Step = { kind: 'confirm' } | { kind: 'move'; message: string };

export function DeleteStageDialog({ stage, destinations, onCancel, onConfirm }: DeleteStageDialogProps) {
  const [step, setStep] = useState<Step>({ kind: 'confirm' });
  const [destination, setDestination] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const selectId = useId();
  const messageId = useId();

  // No passo 2, o foco vai para a escolha do destino (ou para Cancelar, se não há destino).
  useEffect(() => {
    if (step.kind !== 'move') return;
    (selectRef.current ?? cancelRef.current)?.focus();
  }, [step]);

  const requestClose = (open: boolean) => {
    if (!open && !busy) onCancel();
  };

  const confirm = async () => {
    let moveTo: string | null = null;
    if (step.kind === 'move') {
      if (destination === '') {
        setError(DELETE_STAGE_MESSAGES.chooseDestination);
        selectRef.current?.focus();
        return;
      }
      moveTo = destination;
    }
    setError(null);
    setBusy(true);
    try {
      await onConfirm(moveTo);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setStep({ kind: 'move', message: e.message });
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const canMove = destinations.length > 0;
  const showAction = step.kind === 'confirm' || canMove;

  return (
    <Dialog
      open
      onOpenChange={requestClose}
      role="alertdialog"
      title={`Excluir a etapa “${stage.name}”?`}
      description={
        step.kind === 'confirm'
          ? 'A etapa sai do workflow. Se ela tiver visitantes, você escolhe para qual etapa movê-los.'
          : undefined
      }
      initialFocus={cancelRef}
      closeOnBackdropClick={false}
      hideCloseButton
      className="max-w-md"
      footer={
        <>
          <Button ref={cancelRef} variant="outline" disabled={busy} onClick={() => requestClose(false)}>
            Cancelar
          </Button>
          {showAction ? (
            <Button variant="destructive" isLoading={busy} onClick={() => void confirm()}>
              {step.kind === 'confirm' ? 'Excluir etapa' : 'Mover e excluir'}
            </Button>
          ) : null}
        </>
      }
    >
      {step.kind === 'move' ? (
        <div className="grid gap-3">
          <p id={messageId} className="text-sm">
            {step.message}
          </p>
          {canMove ? (
            <div className="grid gap-1.5">
              <Label htmlFor={selectId}>Etapa de destino</Label>
              <Select
                ref={selectRef}
                id={selectId}
                value={destination}
                aria-describedby={messageId}
                aria-invalid={error === DELETE_STAGE_MESSAGES.chooseDestination ? true : undefined}
                onChange={(e) => {
                  setDestination(e.target.value);
                  setError(null);
                }}
              >
                <option value="">Escolha a etapa</option>
                {destinations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{DELETE_STAGE_MESSAGES.noDestination}</p>
          )}
        </div>
      ) : null}
      <FormAlert message={error} />
    </Dialog>
  );
}
