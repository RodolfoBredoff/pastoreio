// Campos do cadastro do visitante, usados no "Novo visitante" e na edição (Req. 6.1, 6.2, 6.8, 8.5).
//
// - Uma coluna no celular (360 px) e duas a partir de `sm`; textos longos (endereço e observações)
//   ocupam a linha inteira.
// - Rótulo, dica e erro ligados ao campo por `htmlFor` e `aria-describedby` (`Field` e `SelectField`
//   das páginas do Gestor). Os erros vêm do esquema do shared ou do `field` do 422 da API.
// - Responsável só aparece para quem pode escolher (`responsible`): o Gestor. Para os outros, a tela
//   mostra o Responsável como texto (`responsibleText`).
import { createRef, useId, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { Field } from '../auth-form';
import { colorClasses } from '../board/colors';
import type { TagJson, UserOption } from '../board/types';
import { FIELD_CLASS, Label } from '../ui/input';
import { SelectField } from '../users/form-parts';
import type { VisitorFormValues } from './visitor-model';

export type FormField =
  | 'full_name'
  | 'phone'
  | 'email'
  | 'address'
  | 'first_visit_date'
  | 'origin'
  | 'notes'
  | 'stage_id'
  | 'responsible_id'
  | 'tag_ids';

export type FieldErrors = Partial<Record<FormField, string>>;

/** Ordem dos campos na tela, para focar o primeiro com erro. */
export const FIELD_ORDER: readonly FormField[] = [
  'full_name',
  'phone',
  'email',
  'address',
  'first_visit_date',
  'origin',
  'stage_id',
  'responsible_id',
  'tag_ids',
  'notes',
];

export type FieldRefs = Record<FormField, RefObject<HTMLElement | null>>;

/** Um ref por campo, estável entre renderizações. */
export function useFieldRefs(): FieldRefs {
  const [refs] = useState(() => Object.fromEntries(FIELD_ORDER.map((key) => [key, createRef<HTMLElement>()])) as FieldRefs);
  return refs;
}

export function fieldOf(field: string | null): FormField | null {
  return FIELD_ORDER.find((key) => key === field) ?? null;
}

type TextAreaFieldProps = Omit<ComponentProps<'textarea'>, 'id' | 'aria-invalid' | 'aria-describedby'> & {
  label: string;
  hint?: string | undefined;
  error?: string | null | undefined;
};

/** `<textarea>` com rótulo, dica e erro, como o `Field`. */
export function TextAreaField({ label, hint, error, className, ...textarea }: TextAreaFieldProps) {
  const id = useId();
  const hintId = `${id}-dica`;
  const errorId = `${id}-erro`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ');
  return (
    <div className={cn('space-y-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        rows={3}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        className={cn(FIELD_CLASS, 'block min-h-20 resize-y px-3 py-2')}
        {...textarea}
      />
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

type TagPickerProps = {
  options: readonly TagJson[];
  selected: readonly string[];
  onChange: (tagIds: string[]) => void;
  error?: string | undefined;
  /** Recebe o foco quando o erro é das tags. */
  focusRef?: RefObject<HTMLElement | null> | undefined;
  className?: string | undefined;
};

/** Seleção múltipla de tags do catálogo, com a cor de cada uma (Req. 8.5). */
export function TagPicker({ options, selected, onChange, error, focusRef, className }: TagPickerProps) {
  const errorId = useId();
  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...selected.filter((t) => t !== id), id] : selected.filter((t) => t !== id));
  return (
    <fieldset
      ref={focusRef as RefObject<HTMLFieldSetElement | null> | undefined}
      tabIndex={-1}
      aria-describedby={error ? errorId : undefined}
      className={cn('min-w-0 space-y-1.5 focus:outline-none', className)}
    >
      <legend className="text-sm font-medium leading-none">Tags</legend>
      {options.length === 0 ? (
        <p className="pt-1.5 text-sm text-muted-foreground">Nenhuma tag cadastrada.</p>
      ) : (
        <div className="flex flex-wrap gap-2 pt-1.5">
          {options.map((tag) => (
            <label
              key={tag.id}
              className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
            >
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-primary"
                checked={selected.includes(tag.id)}
                onChange={(e) => toggle(tag.id, e.target.checked)}
              />
              <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full', colorClasses(tag.color).dot)} />
              <span className="truncate">{tag.name}</span>
            </label>
          ))}
        </div>
      )}
      {error ? (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

export type VisitorFormFieldsProps = {
  values: VisitorFormValues;
  onChange: (patch: Partial<VisitorFormValues>) => void;
  errors: FieldErrors;
  refs: FieldRefs;
  tagOptions: readonly TagJson[];
  /** Opções de Responsável; ausente, o campo não é editável. */
  responsible?: readonly UserOption[] | undefined;
  /** Texto do Responsável quando o campo não é editável (por exemplo, para o Acolhedor). */
  responsibleText?: ReactNode;
  /** Campo extra depois da data (o seletor de etapa do cadastro). */
  stageField?: ReactNode;
  /** Dica da data (no cadastro: sem data, vale a de hoje). */
  dateHint?: string | undefined;
};

export function VisitorFormFields({
  values,
  onChange,
  errors,
  refs,
  tagOptions,
  responsible,
  responsibleText,
  stageField,
  dateHint,
}: VisitorFormFieldsProps) {
  const ref = <T extends HTMLElement>(key: FormField) => refs[key] as RefObject<T | null>;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field
        ref={ref<HTMLInputElement>('full_name')}
        label="Nome"
        name="full_name"
        autoComplete="off"
        required
        className="sm:col-span-2"
        error={errors.full_name}
        value={values.full_name}
        onChange={(e) => onChange({ full_name: e.target.value })}
      />
      <Field
        ref={ref<HTMLInputElement>('phone')}
        label="Telefone"
        name="phone"
        type="tel"
        inputMode="tel"
        autoComplete="off"
        hint="DDD e número, com ou sem máscara."
        error={errors.phone}
        value={values.phone}
        onChange={(e) => onChange({ phone: e.target.value })}
      />
      <Field
        ref={ref<HTMLInputElement>('email')}
        label="E-mail"
        name="email"
        type="email"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.email}
        value={values.email}
        onChange={(e) => onChange({ email: e.target.value })}
      />
      <Field
        ref={ref<HTMLInputElement>('address')}
        label="Endereço"
        name="address"
        autoComplete="off"
        className="sm:col-span-2"
        error={errors.address}
        value={values.address}
        onChange={(e) => onChange({ address: e.target.value })}
      />
      <Field
        ref={ref<HTMLInputElement>('first_visit_date')}
        label="Data da primeira visita"
        name="first_visit_date"
        type="date"
        hint={dateHint}
        error={errors.first_visit_date}
        value={values.first_visit_date}
        onChange={(e) => onChange({ first_visit_date: e.target.value })}
      />
      <Field
        ref={ref<HTMLInputElement>('origin')}
        label="Origem ou quem convidou"
        name="origin"
        autoComplete="off"
        error={errors.origin}
        value={values.origin}
        onChange={(e) => onChange({ origin: e.target.value })}
      />
      {stageField}
      {responsible === undefined ? (
        responsibleText === undefined ? null : (
          <div className="space-y-1.5">
            <p className="text-sm font-medium leading-none">Responsável</p>
            <p className="text-sm">{responsibleText}</p>
          </div>
        )
      ) : (
        <SelectField
          ref={ref<HTMLSelectElement>('responsible_id')}
          label="Responsável"
          name="responsible_id"
          error={errors.responsible_id}
          value={values.responsible_id}
          onChange={(e) => onChange({ responsible_id: e.target.value })}
        >
          <option value="">Sem responsável</option>
          {responsible.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name}
            </option>
          ))}
        </SelectField>
      )}
      <TagPicker
        className="sm:col-span-2"
        options={tagOptions}
        selected={values.tag_ids}
        onChange={(tag_ids) => onChange({ tag_ids })}
        error={errors.tag_ids}
        focusRef={refs.tag_ids}
      />
      <TextAreaField
        ref={ref<HTMLTextAreaElement>('notes')}
        label="Observações"
        name="notes"
        className="sm:col-span-2"
        error={errors.notes}
        value={values.notes}
        onChange={(e) => onChange({ notes: e.target.value })}
      />
    </div>
  );
}
