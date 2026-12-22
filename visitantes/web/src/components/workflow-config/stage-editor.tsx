// Edição das etapas no diálogo do workflow: campos de uma etapa, linha da lista (editar, mover,
// excluir) e formulário de nova etapa. A validação usa os esquemas do `shared`; a gravação é do
// diálogo, que serializa as chamadas (um pedido por vez).
import { useId, useState, type FormEvent } from 'react';
import { COLORS, LIMITS, type StageCreateInput, type StageUpdateInput } from '@visitantes/shared/validation';
import type { StageKind } from '@visitantes/shared/types';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';
import { Input, Label } from '../ui/input';
import { Select } from '../ui/select';
import { FieldError, FormAlert, formError, parseError, type FormErrorInfo } from './form-errors';
import { IconArrowDown, IconArrowUp, IconPlus, IconTrash } from './icons';
import {
  COLOR_LABELS,
  createStageBody,
  describeExpectedDays,
  draftOf,
  EMPTY_STAGE_DRAFT,
  isColor,
  KIND_LABELS,
  KIND_OPTIONS,
  STAGE_FIELDS,
  stageChanges,
  swatchClass,
  updateStageBody,
  type StageDraft,
  type StageField,
} from './stage-options';
import type { StageJson } from './types';

type StageErrors = Partial<Record<StageField, string>>;

function isStageField(value: string): value is StageField {
  return (STAGE_FIELDS as readonly string[]).includes(value);
}

function fieldId(prefix: string, field: StageField, color: string): string {
  if (field === 'name') return `${prefix}-name`;
  if (field === 'expected_days') return `${prefix}-days`;
  if (field === 'kind') return `${prefix}-kind`;
  return `${prefix}-color-${isColor(color) ? color : 'slate'}`;
}

/** Mostra o erro no campo (e põe o foco nele) ou no aviso do formulário. */
function useStageErrors(prefix: string) {
  const [errors, setErrors] = useState<StageErrors>({});
  const [alert, setAlert] = useState<string | null>(null);
  const show = (info: FormErrorInfo, draft: StageDraft) => {
    if (info.field !== null && isStageField(info.field)) {
      setErrors({ [info.field]: info.message });
      setAlert(null);
      document.getElementById(fieldId(prefix, info.field, draft.color))?.focus();
    } else {
      setErrors({});
      setAlert(info.message);
    }
  };
  const clear = () => {
    setErrors({});
    setAlert(null);
  };
  return { errors, alert, show, clear };
}

type StageFieldsProps = {
  idPrefix: string;
  draft: StageDraft;
  errors: StageErrors;
  onChange: (draft: StageDraft) => void;
};

/** Nome, cor (amostras), prazo esperado e tipo de uma etapa. */
export function StageFields({ idPrefix, draft, errors, onChange }: StageFieldsProps) {
  const errorId = (field: StageField) => `${idPrefix}-${field}-erro`;
  const described = (field: StageField) => (errors[field] ? errorId(field) : undefined);
  const invalid = (field: StageField) => (errors[field] ? true : undefined);

  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-name`}>Nome da etapa</Label>
        <Input
          id={`${idPrefix}-name`}
          value={draft.name}
          autoComplete="off"
          aria-invalid={invalid('name')}
          aria-describedby={described('name')}
          onChange={(e) => onChange({ ...draft, name: e.target.value })}
        />
        <FieldError id={errorId('name')} message={errors.name} />
      </div>

      <fieldset className="grid gap-1.5" aria-describedby={described('color')}>
        <legend className="mb-1.5 text-sm font-medium leading-none">Cor</legend>
        <div className="flex flex-wrap gap-2">
          {COLORS.map((color) => (
            <label key={color} className="relative inline-flex" title={COLOR_LABELS[color]}>
              <input
                id={`${idPrefix}-color-${color}`}
                type="radio"
                name={`${idPrefix}-color`}
                value={color}
                checked={draft.color === color}
                aria-label={COLOR_LABELS[color]}
                className="peer sr-only"
                onChange={() => onChange({ ...draft, color })}
              />
              <span
                aria-hidden="true"
                className={cn(
                  'size-7 rounded-full ring-offset-2 ring-offset-background transition-shadow',
                  'peer-checked:ring-2 peer-checked:ring-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring',
                  swatchClass(color),
                )}
              />
            </label>
          ))}
        </div>
        <FieldError id={errorId('color')} message={errors.color} />
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-days`}>Prazo esperado (dias)</Label>
          <Input
            id={`${idPrefix}-days`}
            value={draft.days}
            inputMode="numeric"
            autoComplete="off"
            placeholder="Sem prazo"
            aria-invalid={invalid('expected_days')}
            aria-describedby={described('expected_days')}
            onChange={(e) => onChange({ ...draft, days: e.target.value })}
          />
          <FieldError id={errorId('expected_days')} message={errors.expected_days} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-kind`}>Tipo da etapa</Label>
          <Select
            id={`${idPrefix}-kind`}
            value={draft.kind}
            aria-invalid={invalid('kind')}
            aria-describedby={described('kind')}
            onChange={(e) => onChange({ ...draft, kind: e.target.value as StageKind })}
          >
            {KIND_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <FieldError id={errorId('kind')} message={errors.kind} />
        </div>
      </div>
    </div>
  );
}

type StageRowProps = {
  stage: StageJson;
  index: number;
  total: number;
  /** Alguma gravação do diálogo em andamento: os botões ficam desabilitados. */
  locked: boolean;
  /** A gravação em andamento é desta etapa. */
  saving: boolean;
  /** Grava; resolve com a etapa salva (ou `undefined` se outra gravação estava em andamento). */
  onSave: (stage: StageJson, body: StageUpdateInput) => Promise<StageJson | undefined>;
  onMove: (index: number, delta: -1 | 1) => void;
  onDelete: (stage: StageJson) => void;
};

/** Uma etapa da lista, com edição no lugar. O rascunho continua quando a etapa muda de posição. */
export function StageRow({ stage, index, total, locked, saving, onSave, onMove, onDelete }: StageRowProps) {
  const idPrefix = useId();
  const [draft, setDraft] = useState<StageDraft>(() => draftOf(stage));
  const { errors, alert, show, clear } = useStageErrors(idPrefix);
  const dirty = Object.keys(stageChanges(stage, draft)).length > 0;

  const discard = () => {
    setDraft(draftOf(stage));
    clear();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locked) return;
    const body = updateStageBody(stage, draft);
    if (body === null) {
      discard();
      return;
    }
    if (!body.ok) {
      show(parseError(body, STAGE_FIELDS), draft);
      return;
    }
    clear();
    try {
      const saved = await onSave(stage, body.data);
      if (saved !== undefined) setDraft(draftOf(saved));
    } catch (error) {
      show(formError(error, STAGE_FIELDS), draft);
    }
  };

  return (
    <li className="rounded-md border p-3">
      <form aria-label={`Etapa ${stage.name}`} noValidate onSubmit={(e) => void submit(e)} className="grid gap-3">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className={cn('size-3 shrink-0 rounded-full', swatchClass(stage.color))} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">
              {index + 1}. {stage.name}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {KIND_LABELS[stage.kind]} · {describeExpectedDays(stage.expected_days)}
            </p>
          </div>
          <Button
            variant="outline"
            size="icon"
            aria-label={`Mover ${stage.name} para cima`}
            disabled={locked || index === 0}
            onClick={() => onMove(index, -1)}
          >
            <IconArrowUp />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label={`Mover ${stage.name} para baixo`}
            disabled={locked || index === total - 1}
            onClick={() => onMove(index, 1)}
          >
            <IconArrowDown />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label={`Excluir etapa ${stage.name}`}
            className="text-destructive"
            disabled={locked}
            onClick={() => onDelete(stage)}
          >
            <IconTrash />
          </Button>
        </div>

        <StageFields idPrefix={idPrefix} draft={draft} errors={errors} onChange={setDraft} />
        <FormAlert message={alert} />

        {dirty ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" disabled={saving} onClick={discard}>
              Descartar
            </Button>
            <Button type="submit" size="sm" isLoading={saving} disabled={locked}>
              Salvar etapa
            </Button>
          </div>
        ) : null}
      </form>
    </li>
  );
}

type AddStageFormProps = {
  /** Quantas etapas o workflow já tem. */
  count: number;
  locked: boolean;
  saving: boolean;
  /** Grava; resolve com a etapa criada (ou `undefined` se outra gravação estava em andamento). */
  onAdd: (body: StageCreateInput) => Promise<StageJson | undefined>;
};

/** Formulário de nova etapa, que entra depois da última (Req. 5.4). */
export function AddStageForm({ count, locked, saving, onAdd }: AddStageFormProps) {
  const idPrefix = useId();
  const headingId = `${idPrefix}-titulo`;
  const [draft, setDraft] = useState<StageDraft>(EMPTY_STAGE_DRAFT);
  const { errors, alert, show, clear } = useStageErrors(idPrefix);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locked) return;
    if (count >= LIMITS.stagesPerWorkflow) {
      show({ field: null, message: `Um workflow tem no máximo ${LIMITS.stagesPerWorkflow} etapas` }, draft);
      return;
    }
    const body = createStageBody(draft);
    if (!body.ok) {
      show(parseError(body, STAGE_FIELDS), draft);
      return;
    }
    clear();
    try {
      const created = await onAdd(body.data);
      if (created !== undefined) {
        setDraft(EMPTY_STAGE_DRAFT);
        document.getElementById(`${idPrefix}-name`)?.focus();
      }
    } catch (error) {
      show(formError(error, STAGE_FIELDS), draft);
    }
  };

  return (
    <section className="grid gap-3 rounded-md border border-dashed p-3">
      <div className="space-y-1">
        <h3 id={headingId} className="text-sm font-semibold">
          Nova etapa
        </h3>
        <p className="text-xs text-muted-foreground">A etapa nova entra no fim da lista.</p>
      </div>
      <form aria-labelledby={headingId} noValidate onSubmit={(e) => void submit(e)} className="grid gap-3">
        <StageFields idPrefix={idPrefix} draft={draft} errors={errors} onChange={setDraft} />
        <FormAlert message={alert} />
        <div className="flex justify-end">
          <Button type="submit" isLoading={saving} disabled={locked}>
            {saving ? null : <IconPlus />}
            Adicionar etapa
          </Button>
        </div>
      </form>
    </section>
  );
}
