// "Novo visitante" no workflow aberto no quadro (Req. 6.1–6.8, 8.5, 9.10).
//
// - Data da primeira visita preenchida com hoje em America/Sao_Paulo (`todayInSaoPaulo`, Req. 6.3) e
//   etapa inicial na primeira do workflow (Req. 6.1), as duas alteráveis.
// - Responsável só para o Gestor (Req. 6.8), com "Sem responsável" por padrão. O Acolhedor não vê o
//   campo e o corpo não leva `responsible_id`: a API grava ele mesmo (Req. 6.7).
// - Antes de enviar, `visitorCreateSchema` do shared, com as mensagens da API. Erro de campo (do
//   esquema ou do 422 com `field`) fica embaixo do campo e recebe o foco; o resto vai para o aviso.
// - Enquanto o pedido roda, Esc, Fechar e Cancelar não fecham.
import { useState, type FormEvent, type RefObject } from 'react';
import { todayInSaoPaulo } from '@visitantes/shared/dates';
import type { Actor } from '@visitantes/shared/policy';
import { parseInput, visitorCreateSchema } from '@visitantes/shared/validation';
import { api, ApiError, errorMessage } from '../../api-client';
import type { StageJson, TagJson, UserOption } from '../board/types';
import { FormDialog, FormError, SelectField, useFocusFirstError } from '../users/form-parts';
import { FIELD_ORDER, fieldOf, useFieldRefs, VisitorFormFields, type FieldErrors } from './fields';
import type { VisitorJson } from './types';
import { choosesResponsibleOnCreate, emptyFormValues, type VisitorFormValues } from './visitor-model';

export type CreateVisitorDialogProps = {
  me: Actor;
  workflow: { id: string; name: string };
  stages: readonly StageJson[];
  tagOptions: readonly TagJson[];
  responsibleOptions: readonly UserOption[];
  onClose: () => void;
  onCreated: (visitor: VisitorJson) => void;
};

export function CreateVisitorDialog({
  me,
  workflow,
  stages,
  tagOptions,
  responsibleOptions,
  onClose,
  onCreated,
}: CreateVisitorDialogProps) {
  const [values, setValues] = useState<VisitorFormValues>(() => emptyFormValues(todayInSaoPaulo(new Date())));
  const [stageId, setStageId] = useState(stages[0]?.id ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const refs = useFieldRefs();
  useFocusFirstError(errors, refs, FIELD_ORDER);
  const choosesResponsible = choosesResponsibleOnCreate(me);

  const showError = (field: string | null, message: string) => {
    const key = fieldOf(field);
    if (key === null) {
      setErrors({});
      setAlert(message);
    } else {
      setErrors({ [key]: message });
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setAlert(null);
    const parsed = parseInput(visitorCreateSchema, {
      full_name: values.full_name,
      phone: values.phone,
      email: values.email,
      address: values.address,
      first_visit_date: values.first_visit_date,
      origin: values.origin,
      notes: values.notes,
      stage_id: stageId === '' ? undefined : stageId,
      tag_ids: values.tag_ids,
      ...(choosesResponsible ? { responsible_id: values.responsible_id === '' ? null : values.responsible_id } : {}),
    });
    if (!parsed.ok) {
      showError(parsed.field, parsed.message);
      return;
    }
    setErrors({});
    setSubmitting(true);
    let visitor: VisitorJson;
    try {
      visitor = (await api.post<{ visitor: VisitorJson }>(`/api/workflows/${encodeURIComponent(workflow.id)}/visitors`, parsed.data))
        .visitor;
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.status === 422) showError(error.field, error.message);
      else showError(null, errorMessage(error));
      return;
    }
    onCreated(visitor);
  };

  return (
    <FormDialog
      title="Novo visitante"
      description={`Registre a primeira visita no workflow “${workflow.name}”.`}
      submitLabel="Cadastrar visitante"
      submitting={submitting}
      onClose={onClose}
      onSubmit={(event) => void submit(event)}
    >
      <FormError message={alert} />
      <VisitorFormFields
        values={values}
        onChange={(patch) => setValues((v) => ({ ...v, ...patch }))}
        errors={errors}
        refs={refs}
        tagOptions={tagOptions}
        responsible={choosesResponsible ? responsibleOptions : undefined}
        dateHint="Se ficar em branco, vale a data de hoje."
        stageField={
          <SelectField
            ref={refs.stage_id as RefObject<HTMLSelectElement | null>}
            label="Etapa"
            name="stage_id"
            hint="Etapa em que o visitante entra no quadro."
            error={errors.stage_id}
            value={stageId}
            onChange={(e) => setStageId(e.target.value)}
          >
            {stages.map((stage) => (
              <option key={stage.id} value={stage.id}>
                {stage.name}
              </option>
            ))}
          </SelectField>
        }
      />
    </FormDialog>
  );
}
