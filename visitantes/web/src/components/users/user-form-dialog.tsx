// Diálogos "Novo usuário" e "Editar usuário" da página `/usuarios` (Req. 4.1, 4.2, 4.3).
//
// - Antes de enviar, os campos passam pelo esquema do shared (`userCreateSchema`, `userUpdateSchema`),
//   com as mesmas mensagens da API. Se falhar, nada vai à API e o foco vai para o primeiro campo com erro.
// - Erros da API: 422 com `field` e 409 do e-mail repetido (`field: "email"`) aparecem embaixo do
//   campo; os outros (409 do último gestor, rede, 5xx) aparecem no aviso do formulário.
// - Criar: 201 devolve o usuário `invited` e o convite saiu. 502 quer dizer que o usuário foi criado,
//   mas o e-mail não saiu: o diálogo fecha e a página mostra a mensagem da API (`onInviteFailed`).
// - O e-mail não muda na edição (a API não aceita); aparece só para conferência.
// - Enquanto o pedido roda, Esc, Fechar e Cancelar não fecham o diálogo.
import { useRef, useState, type FormEvent } from 'react';
import type { Role } from '@visitantes/shared/policy';
import { parseInput, ROLES, userCreateSchema, userUpdateSchema } from '@visitantes/shared/validation';
import { api, ApiError, errorMessage } from '../../api-client';
import { Field } from '../auth-form';
import { FormDialog, FormError, SelectField, useFocusFirstError } from './form-parts';
import { parseUserReply, USER_ROLE_LABELS, userPath, type ManagedUser } from './user-types';

const ROLE_HINT =
  'Gestor configura workflows, tags e usuários e vê todos os visitantes. Acolhedor vê só os visitantes de que é Responsável.';
const PHONE_HINT = 'Opcional. DDD e número, com ou sem máscara.';
const SELF_DEMOTION_HINT = 'Ao salvar como Acolhedor, você perde o acesso às páginas de Gestor.';

type CreateField = 'name' | 'email' | 'phone' | 'role';
type EditField = 'name' | 'phone' | 'role';
const CREATE_ORDER: readonly CreateField[] = ['name', 'email', 'phone', 'role'];
const EDIT_ORDER: readonly EditField[] = ['name', 'phone', 'role'];

function fieldOf<K extends string>(order: readonly K[], field: string | null): K | null {
  return order.find((key) => key === field) ?? null;
}

function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

function RoleOptions() {
  return (
    <>
      {ROLES.map((role) => (
        <option key={role} value={role}>
          {USER_ROLE_LABELS[role]}
        </option>
      ))}
    </>
  );
}

export type NewUserDialogProps = {
  onClose: () => void;
  /** 201: usuário criado e convite enviado. */
  onCreated: (user: ManagedUser) => void;
  /** 502: usuário criado sem o convite; `message` é a da API. */
  onInviteFailed: (message: string) => void;
};

export function NewUserDialog({ onClose, onCreated, onInviteFailed }: NewUserDialogProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<Role>('acolhedor');
  const [errors, setErrors] = useState<Partial<Record<CreateField, string>>>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const refs = {
    name: useRef<HTMLInputElement>(null),
    email: useRef<HTMLInputElement>(null),
    phone: useRef<HTMLInputElement>(null),
    role: useRef<HTMLSelectElement>(null),
  };
  useFocusFirstError(errors, refs, CREATE_ORDER);

  const showError = (field: string | null, message: string) => {
    const key = fieldOf(CREATE_ORDER, field);
    if (key === null) setAlert(message);
    else setErrors({ [key]: message });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setAlert(null);
    const parsed = parseInput(userCreateSchema, { name, email, phone, role });
    if (!parsed.ok) {
      setErrors({});
      showError(parsed.field, parsed.message);
      return;
    }
    setErrors({});
    setSubmitting(true);
    let user: ManagedUser;
    try {
      user = parseUserReply(await api.post('/api/users', parsed.data));
    } catch (error) {
      if (error instanceof ApiError && error.status === 502) {
        onInviteFailed(error.message);
        return;
      }
      setSubmitting(false);
      if (error instanceof ApiError && (error.status === 409 || error.status === 422)) showError(error.field, error.message);
      else setAlert(errorMessage(error));
      return;
    }
    onCreated(user);
  };

  return (
    <FormDialog
      title="Novo usuário"
      description="A pessoa recebe por e-mail um convite para definir a senha. O convite vale por 7 dias."
      submitLabel="Criar e enviar convite"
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
        error={errors.name}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Field
        ref={refs.email}
        label="E-mail"
        name="email"
        type="email"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.email}
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <Field
        ref={refs.phone}
        label="Telefone"
        name="phone"
        type="tel"
        inputMode="tel"
        autoComplete="off"
        hint={PHONE_HINT}
        error={errors.phone}
        value={phone}
        onChange={(event) => setPhone(event.target.value)}
      />
      <SelectField
        ref={refs.role}
        label="Perfil"
        name="role"
        hint={ROLE_HINT}
        error={errors.role}
        value={role}
        onChange={(event) => {
          if (isRole(event.target.value)) setRole(event.target.value);
        }}
      >
        <RoleOptions />
      </SelectField>
    </FormDialog>
  );
}

export type EditUserDialogProps = {
  user: ManagedUser;
  /** O usuário editado é quem está usando o portal. */
  isSelf: boolean;
  onClose: () => void;
  onSaved: (user: ManagedUser) => void;
};

export function EditUserDialog({ user, isSelf, onClose, onSaved }: EditUserDialogProps) {
  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone ?? '');
  const [role, setRole] = useState<Role>(user.role);
  const [errors, setErrors] = useState<Partial<Record<EditField, string>>>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const refs = {
    name: useRef<HTMLInputElement>(null),
    phone: useRef<HTMLInputElement>(null),
    role: useRef<HTMLSelectElement>(null),
  };
  useFocusFirstError(errors, refs, EDIT_ORDER);

  const showError = (field: string | null, message: string) => {
    const key = fieldOf(EDIT_ORDER, field);
    if (key === null) setAlert(message);
    else setErrors({ [key]: message });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setAlert(null);
    const parsed = parseInput(userUpdateSchema, { name, phone, role });
    if (!parsed.ok) {
      setErrors({});
      showError(parsed.field, parsed.message);
      return;
    }
    setErrors({});
    setSubmitting(true);
    let saved: ManagedUser;
    try {
      saved = parseUserReply(await api.patch(userPath(user.id), parsed.data));
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.status === 422) showError(error.field, error.message);
      else setAlert(errorMessage(error));
      return;
    }
    onSaved(saved);
  };

  const roleHint = isSelf && user.role === 'gestor' && role === 'acolhedor' ? SELF_DEMOTION_HINT : ROLE_HINT;

  return (
    <FormDialog
      title="Editar usuário"
      description={`E-mail: ${user.email}. O e-mail não pode ser alterado.`}
      submitLabel="Salvar"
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
        error={errors.name}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Field
        ref={refs.phone}
        label="Telefone"
        name="phone"
        type="tel"
        inputMode="tel"
        autoComplete="off"
        hint={PHONE_HINT}
        error={errors.phone}
        value={phone}
        onChange={(event) => setPhone(event.target.value)}
      />
      <SelectField
        ref={refs.role}
        label="Perfil"
        name="role"
        hint={roleHint}
        error={errors.role}
        value={role}
        onChange={(event) => {
          if (isRole(event.target.value)) setRole(event.target.value);
        }}
      >
        <RoleOptions />
      </SelectField>
    </FormDialog>
  );
}
