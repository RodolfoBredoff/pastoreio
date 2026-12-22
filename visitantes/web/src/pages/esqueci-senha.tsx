// Página "Esqueci minha senha" (Req. 3.6).
//
// `POST /api/auth/forgot` responde 202 para qualquer e-mail, cadastrado ou não. O portal mostra sempre
// a mesma confirmação neutra, com o foco nela, para não revelar quais e-mails têm conta. Só falhas que
// impedem o pedido (rede, 5xx, 429 do API Gateway, 422) aparecem como erro, e o formulário continua.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { forgotPasswordSchema, parseInput } from '@visitantes/shared/validation';
import { api, ApiError, errorMessage } from '../api-client';
import { Callout, Field, PageIntro, TEXT_LINK_CLASS } from '../components/auth-form';
import { Button, buttonClass } from '../components/ui/button';

const FORGOT_CONFIRMATION = {
  title: 'Pedido recebido',
  body: 'Se o e-mail estiver cadastrado, enviaremos um link para você criar uma senha nova. O link vale por 1 hora e só pode ser usado uma vez.',
} as const;

export default function EsqueciSenhaPage() {
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<{ message: string } | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);

  // Um objeto novo a cada erro, para focar o campo de novo mesmo com a mesma mensagem.
  useEffect(() => {
    if (fieldError !== null) emailRef.current?.focus();
  }, [fieldError]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setAlert(null);
    const parsed = parseInput(forgotPasswordSchema, { email });
    if (!parsed.ok) {
      setFieldError({ message: parsed.message });
      return;
    }
    setFieldError(null);
    setSubmitting(true);
    try {
      await api.post('/api/auth/forgot', parsed.data, { redirectOn401: false });
      setSent(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 422 && error.field === 'email') {
        setFieldError({ message: error.message });
      } else {
        setAlert(errorMessage(error));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <title>Esqueci minha senha · Visitantes</title>
      <PageIntro title="Esqueci minha senha">
        {sent ? null : 'Informe o e-mail da sua conta. Enviaremos um link para você criar uma senha nova.'}
      </PageIntro>
      {sent ? (
        <div className="space-y-4">
          <Callout tone="success" title={FORGOT_CONFIRMATION.title}>
            <p>{FORGOT_CONFIRMATION.body}</p>
            <p>Não chegou? Confira a caixa de spam ou peça de novo daqui a alguns minutos.</p>
          </Callout>
          <Link to="/login" className={buttonClass({ variant: 'outline', size: 'lg', className: 'w-full' })}>
            Voltar para o login
          </Link>
        </div>
      ) : (
        <>
          <form noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
            {alert === null ? null : <Callout tone="error" title={alert} />}
            <Field
              ref={emailRef}
              label="E-mail"
              name="email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              error={fieldError?.message}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
            <Button type="submit" size="lg" className="w-full" isLoading={submitting}>
              Enviar link
            </Button>
          </form>
          <p className="text-center text-sm">
            <Link to="/login" className={TEXT_LINK_CLASS}>
              Voltar para o login
            </Link>
          </p>
        </>
      )}
    </div>
  );
}
