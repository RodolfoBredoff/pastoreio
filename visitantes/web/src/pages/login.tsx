// Página de login (Req. 3.1, 3.2, 3.3).
//
// - Confere os campos com o `loginSchema` do shared (as mesmas mensagens da API) antes de enviar.
// - `POST /api/auth/login`: 200 abre a sessão (cookie `__Host-vs`). O portal recarrega o AuthContext
//   (`refresh`) e vai para `voltar`, depois de passar por `safeVoltar`, ou para o quadro.
// - 401 ("E-mail ou senha inválidos", igual para e-mail desconhecido e senha errada) e 429 (bloqueio
//   de 15 minutos) aparecem no aviso `role="alert"`, que recebe o foco. 422 aparece embaixo do campo.
// - Quem já tem sessão vai direto para o mesmo destino.
// - Mostra o aviso que outra página pediu pelo `state` da navegação (por exemplo, "Senha redefinida")
//   até o primeiro envio.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { loginSchema, parseInput } from '@visitantes/shared/validation';
import { api, ApiError, errorMessage } from '../api-client';
import { useAuth } from '../auth-context';
import { loginNoticeFrom, safeVoltar } from '../auth-paths';
import { Callout, Field, PageIntro, TEXT_LINK_CLASS } from '../components/auth-form';
import { Button } from '../components/ui/button';

type LoginField = 'email' | 'password';
type FieldErrors = Partial<Record<LoginField, string>>;

function isLoginField(field: string | null): field is LoginField {
  return field === 'email' || field === 'password';
}

export default function LoginPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const target = safeVoltar(params.get('voltar'));

  const [notice, setNotice] = useState(() => loginNoticeFrom(location.state));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (errors.email) emailRef.current?.focus();
    else if (errors.password) passwordRef.current?.focus();
  }, [errors]);

  if (auth.status === 'authenticated') return <Navigate to={target} replace />;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setNotice(null);
    setAlert(null);
    const parsed = parseInput(loginSchema, { email, password });
    if (!parsed.ok) {
      if (isLoginField(parsed.field)) setErrors({ [parsed.field]: parsed.message });
      else setAlert(parsed.message);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await api.post('/api/auth/login', parsed.data, { redirectOn401: false });
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.status === 422 && isLoginField(error.field)) {
        setErrors({ [error.field]: error.message });
      } else {
        setAlert(errorMessage(error));
      }
      return;
    }
    // A resposta do login é o corpo de `/api/me`, mas quem guarda a sessão é o AuthContext.
    await auth.refresh();
    void navigate(target, { replace: true });
  };

  return (
    <div className="space-y-6">
      <title>Entrar · Visitantes</title>
      <PageIntro title="Entrar">Use o e-mail e a senha da sua conta.</PageIntro>
      <form noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
        {notice === null ? null : <Callout tone="success" title={notice} />}
        {alert === null ? null : <Callout tone="error" title={alert} />}
        <Field
          ref={emailRef}
          label="E-mail"
          name="email"
          type="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          error={errors.email}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <Field
          ref={passwordRef}
          label="Senha"
          name="password"
          type="password"
          autoComplete="current-password"
          error={errors.password}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <Button type="submit" size="lg" className="w-full" isLoading={submitting}>
          Entrar
        </Button>
      </form>
      <p className="text-center text-sm">
        <Link to="/esqueci-senha" className={TEXT_LINK_CLASS}>
          Esqueci minha senha
        </Link>
      </p>
    </div>
  );
}
