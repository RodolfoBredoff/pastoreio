// Diálogo "Nova tag" e "Editar tag" da página `/tags` (Req. 8.1, 8.2, 8.3).
//
// - Antes de enviar, nome e cor passam pelo `tagCreateSchema` do shared (nome de 1 a 40 caracteres,
//   cor da paleta), com as mesmas mensagens da API.
// - Criar: `POST /api/tags { name, color }`. Editar: `PATCH /api/tags/:id` só com o que mudou (nome,
//   cor ou os dois); sem mudança, o diálogo fecha sem chamar a API.
// - 409 (nome repetido na organização, sem diferença de maiúsculas) aparece embaixo do nome; 422 com
//   `field` embaixo do campo; o resto (rede, 5xx, 404) no aviso do formulário.
import { useRef, useState, type FormEvent } from 'react';
import { LIMITS, parseInput, tagCreateSchema, type Color, type TagUpdateInput } from '@visitantes/shared/validation';
import { api, ApiError, errorMessage } from '../../api-client';
import { Field } from '../auth-form';
import { FormDialog, FormError, useFocusFirstError } from '../users/form-parts';
import { ColorPicker } from './color-picker';
import { parseTagReply, tagPath, type Tag } from './tag-types';

type TagField = 'name' | 'color';
const ORDER: readonly TagField[] = ['name', 'color'];

function fieldOf(field: string | null): TagField | null {
  return ORDER.find((key) => key === field) ?? null;
}

export type TagFormDialogProps = {
  /** Tag em edição; `null` cria uma nova. */
  tag: Tag | null;
  onClose: () => void;
  onSaved: (tag: Tag) => void;
};

export function TagFormDialog({ tag, onClose, onSaved }: TagFormDialogProps) {
  const [name, setName] = useState(tag?.name ?? '');
  const [color, setColor] = useState<Color>(tag?.color ?? 'slate');
  const [errors, setErrors] = useState<Partial<Record<TagField, string>>>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const refs = { name: useRef<HTMLInputElement>(null), color: useRef<HTMLInputElement>(null) };
  useFocusFirstError(errors, refs, ORDER);

  const showError = (field: TagField | null, message: string) => {
    if (field === null) setAlert(message);
    else setErrors({ [field]: message });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setAlert(null);
    const parsed = parseInput(tagCreateSchema, { name, color });
    if (!parsed.ok) {
      setErrors({});
      showError(fieldOf(parsed.field), parsed.message);
      return;
    }
    setErrors({});
    let send: () => Promise<unknown>;
    if (tag === null) {
      send = () => api.post('/api/tags', parsed.data);
    } else {
      const changes: TagUpdateInput = {};
      if (parsed.data.name !== tag.name) changes.name = parsed.data.name;
      if (parsed.data.color !== tag.color) changes.color = parsed.data.color;
      if (changes.name === undefined && changes.color === undefined) {
        onClose();
        return;
      }
      send = () => api.patch(tagPath(tag.id), changes);
    }
    setSubmitting(true);
    let saved: Tag;
    try {
      saved = parseTagReply(await send());
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.status === 409) showError('name', error.message);
      else if (error instanceof ApiError && error.status === 422) showError(fieldOf(error.field), error.message);
      else setAlert(errorMessage(error));
      return;
    }
    onSaved(saved);
  };

  return (
    <FormDialog
      title={tag === null ? 'Nova tag' : 'Editar tag'}
      description={
        tag === null
          ? 'A tag entra no catálogo da organização e pode ser aplicada a qualquer visitante.'
          : 'O nome e a cor novos aparecem em todos os visitantes que têm esta tag.'
      }
      submitLabel={tag === null ? 'Criar tag' : 'Salvar'}
      submitting={submitting}
      onClose={onClose}
      onSubmit={(event) => void submit(event)}
    >
      <FormError message={alert} />
      <Field
        ref={refs.name}
        label="Nome"
        name="name"
        autoComplete="off"
        hint={`Até ${LIMITS.tagName} caracteres, sem repetir o nome de outra tag.`}
        error={errors.name}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <ColorPicker label="Cor" value={color} onChange={setColor} error={errors.color} inputRef={refs.color} />
    </FormDialog>
  );
}
