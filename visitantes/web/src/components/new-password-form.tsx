// Formulário de senha nova com o token do link, usado por `/convite` e `/redefinir-senha`
// (Req. 3.4, 3.6, 3.8).
//
// - O token vem do fragmento `#t=` (`useFragmentToken`, que já o tira do endereço). Sem token no
//   formato que a API aceita, mostra "Link inválido ou incompleto" e o caminho a seguir (`invalidLink`)
//   no lugar do formulário.
// - Antes de enviar, confere a senha com o esquema do shared (de 8 a 200 caracteres contados em pontos
//   de código, como a API) e se a confirmação é igual. Se falhar, nada vai à API.
// - 410 (link usado, expirado ou desconhecido) troca o formulário por "Este link expirou ou já foi
//   usado" e o caminho a seguir (`expiredLink`). Um 422 da senha aparece embaixo do campo; um 422 do
//   token vira "Link inválido ou incompleto". Outros erros (rede, 5xx) vão para o aviso e o formulário
//   continua na tela para tentar de novo.
// - No sucesso, `onSubmit` navega para outra página; o botão fica carregando até lá.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  acceptInviteSchema,
  MESSAGES as VALIDATION_MESSAGES,
  parseInput,
  resetPasswordSchema,
} from '@visitantes/shared/validation';
import { ApiError, errorMessage } from '../api-client';
import { useFragmentToken } from '../auth-token';
import { Callout, Field } from './auth-form';
import { Button } from './ui/button';

const NEW_PASSWORD_TEXTS = {
  invalidLink: VALIDATION_MESSAGES.invalidLink,
  expired: 'Este link expirou ou já foi usado',
  mismatch: 'As senhas não conferem',
  hint: 'Use de 8 a 200 caracteres.',
} as const;

export type NewPasswordInput = { token: string; password: string };

type Props = {
  /** Esquema da rota de destino (`acceptInviteSchema` ou `resetPasswordSchema`). */
  schema: typeof acceptInviteSchema | typeof resetPasswordSchema;
  /** Envia à API e navega no sucesso. Rejeita com `ApiError`. */
  onSubmit: (input: NewPasswordInput) => Promise<void>;
  passwordLabel: string;
  confirmLabel: string;
  submitLabel: string;
  /** Explicação e links mostrados com "Link inválido ou incompleto". */
  invalidLink: ReactNode;
  /** Explicação e links mostrados com "Este link expirou ou já foi usado". */
  expiredLink: ReactNode;
};

type Phase = 'form' | 'invalid' | 'expired';
type FieldErrors = { password?: string; confirm?: string };

export function NewPasswordForm({
  schema,
  onSubmit,
  passwordLabel,
  confirmLabel,
  submitLabel,
  invalidLink,
  expiredLink,
}: Props) {
  const token = useFragmentToken();
  const [phase, setPhase] = useState<Phase>(token === null ? 'invalid' : 'form');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  // Depois de renderizar o erro (para o `aria-describedby` já apontar para ele), foca o campo.
  useEffect(() => {
    if (errors.password) passwordRef.current?.focus();
    else if (errors.confirm) confirmRef.current?.focus();
  }, [errors]);

  if (phase === 'invalid' || token === null) {
    return (
      <Callout tone="error" title={NEW_PASSWORD_TEXTS.invalidLink}>
        {invalidLink}
      </Callout>
    );
  }
  if (phase === 'expired') {
    return (
      <Callout tone="error" title={NEW_PASSWORD_TEXTS.expired}>
        {expiredLink}
      </Callout>
    );
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setAlert(null);
    const parsed = parseInput(schema, { token, password });
    if (!parsed.ok) {
      if (parsed.field === 'token') setPhase('invalid');
      else setErrors({ password: parsed.message });
      return;
    }
    if (confirm !== password) {
      setErrors({ confirm: NEW_PASSWORD_TEXTS.mismatch });
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await onSubmit(parsed.data);
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.status === 410) {
        setPhase('expired');
      } else if (error instanceof ApiError && error.status === 422 && error.field === 'token') {
        setPhase('invalid');
      } else if (error instanceof ApiError && error.status === 422 && error.field === 'password') {
        setErrors({ password: error.message });
      } else {
        setAlert(errorMessage(error));
      }
    }
  };

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
      {alert === null ? null : <Callout tone="error" title={alert} />}
      <Field
        ref={passwordRef}
        label={passwordLabel}
        name="password"
        type="password"
        autoComplete="new-password"
        hint={NEW_PASSWORD_TEXTS.hint}
        error={errors.password}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      <Field
        ref={confirmRef}
        label={confirmLabel}
        name="confirm-password"
        type="password"
        autoComplete="new-password"
        error={errors.confirm}
        value={confirm}
        onChange={(event) => setConfirm(event.target.value)}
      />
      <Button type="submit" size="lg" className="w-full" isLoading={submitting}>
        {submitLabel}
      </Button>
    </form>
  );
}
