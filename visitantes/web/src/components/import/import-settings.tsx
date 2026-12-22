// Destino da importação (Req. 12.9, 12.10): workflow (só os ativos), etapa (padrão: a primeira),
// Responsável (opcional), até 5 tags e "Incluir possíveis duplicados" (padrão: desligado).
import { IMPORT_LIMITS } from '@visitantes/shared/import/limits';
import { useId } from 'react';
import { cn } from '../../lib/cn';
import { colorClasses } from '../board/colors';
import type { StageJson, TagJson, UserOption, WorkflowJson } from '../board/types';
import { SelectField } from '../users/form-parts';

export type ImportSettingsValue = {
  workflowId: string;
  stageId: string;
  /** '' é "Sem responsável". */
  responsibleId: string;
  tagIds: string[];
  includeDuplicates: boolean;
};

export type SettingsField = 'workflow_id' | 'stage_id' | 'responsible_id' | 'tag_ids';
export type SettingsErrors = Partial<Record<SettingsField, string>>;

/** Primeira etapa (as etapas chegam em ordem de posição), ou '' sem etapas. */
export function firstStageId(workflow: WorkflowJson | undefined): string {
  return workflow?.stages[0]?.id ?? '';
}

export function ImportSettings({
  workflows,
  tags,
  users,
  value,
  errors,
  disabled,
  onChange,
  onTagLimit,
}: {
  /** Só os workflows ativos. */
  workflows: readonly WorkflowJson[];
  tags: readonly TagJson[];
  users: readonly UserOption[];
  value: ImportSettingsValue;
  errors: SettingsErrors;
  disabled: boolean;
  onChange: (patch: Partial<ImportSettingsValue>) => void;
  /** Chamado quando o Gestor tenta marcar mais tags que o limite. */
  onTagLimit: () => void;
}) {
  const workflow = workflows.find((w) => w.id === value.workflowId);
  const stages: readonly StageJson[] = workflow?.stages ?? [];

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <SelectField
        label="Workflow"
        hint="Os duplicados são procurados neste workflow."
        error={errors.workflow_id}
        value={value.workflowId}
        disabled={disabled}
        onChange={(e) => onChange({ workflowId: e.target.value })}
      >
        {workflows.map((w) => (
          <option key={w.id} value={w.id} disabled={w.stages.length === 0}>
            {w.stages.length === 0 ? `${w.name} (sem etapas)` : w.name}
          </option>
        ))}
      </SelectField>

      <SelectField
        label="Etapa"
        hint="Etapa em que os visitantes entram."
        error={errors.stage_id}
        value={value.stageId}
        disabled={disabled || stages.length === 0}
        onChange={(e) => onChange({ stageId: e.target.value })}
      >
        {stages.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </SelectField>

      <SelectField
        label="Responsável"
        hint="Opcional. Vale para todos os visitantes criados."
        error={errors.responsible_id}
        value={value.responsibleId}
        disabled={disabled}
        onChange={(e) => onChange({ responsibleId: e.target.value })}
      >
        <option value="">Sem responsável</option>
        {users.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}
          </option>
        ))}
      </SelectField>

      <TagPicker
        tags={tags}
        selected={value.tagIds}
        error={errors.tag_ids}
        disabled={disabled}
        onChange={(tagIds) => onChange({ tagIds })}
        onLimit={onTagLimit}
      />

      <label className="flex items-start gap-2 text-sm sm:col-span-2">
        <input
          type="checkbox"
          className="mt-0.5 size-4 accent-primary"
          checked={value.includeDuplicates}
          disabled={disabled}
          onChange={(e) => onChange({ includeDuplicates: e.target.checked })}
        />
        <span>
          <span className="font-medium">Incluir duplicados</span>
          <span className="block text-xs text-muted-foreground">
            Cria também as linhas marcadas como Duplicada. As inválidas nunca são importadas.
          </span>
        </span>
      </label>
    </div>
  );
}

/** Caixas de seleção das tags. A sexta não é marcada: aparece a mensagem do limite. */
function TagPicker({
  tags,
  selected,
  error,
  disabled,
  onChange,
  onLimit,
}: {
  tags: readonly TagJson[];
  selected: readonly string[];
  error: string | undefined;
  disabled: boolean;
  onChange: (tagIds: string[]) => void;
  onLimit: () => void;
}) {
  const id = useId();
  const hintId = `${id}-dica`;
  const errorId = `${id}-erro`;
  const toggle = (tagId: string, on: boolean) => {
    if (!on) {
      onChange(selected.filter((t) => t !== tagId));
      return;
    }
    if (selected.length >= IMPORT_LIMITS.maxTags) {
      onLimit();
      return;
    }
    onChange([...selected, tagId]);
  };

  return (
    <fieldset className="space-y-1.5" aria-describedby={error ? `${errorId} ${hintId}` : hintId}>
      <legend className="text-sm font-medium leading-none">Tags</legend>
      {tags.length === 0 ? (
        <p className="pt-1.5 text-sm text-muted-foreground">Nenhuma tag cadastrada.</p>
      ) : (
        <div
          className={cn(
            'max-h-40 space-y-0.5 overflow-y-auto rounded-md border p-1.5',
            error ? 'border-destructive' : 'border-input',
          )}
        >
          {tags.map((tag) => (
            <label key={tag.id} className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-sm hover:bg-muted">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={selected.includes(tag.id)}
                disabled={disabled}
                onChange={(e) => toggle(tag.id, e.target.checked)}
              />
              <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full', colorClasses(tag.color).dot)} />
              <span className="truncate">{tag.name}</span>
            </label>
          ))}
        </div>
      )}
      <p id={hintId} className="text-xs text-muted-foreground">
        {`Opcional. Até ${IMPORT_LIMITS.maxTags} tags, aplicadas a todos os visitantes criados.`}
      </p>
      {/* Região viva sempre no DOM, para o leitor de tela anunciar a mensagem quando ela aparece. */}
      <p id={errorId} role="alert" className="text-sm text-destructive">
        {error ?? ''}
      </p>
    </fieldset>
  );
}
