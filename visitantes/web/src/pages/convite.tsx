// Página do convite: `/convite#t=<token>` (Req. 3.4, 3.5, 3.8).
//
// A pessoa convidada define a senha do primeiro acesso. `POST /api/auth/accept-invite` com
// `{token, password}` responde 200 com o corpo de `/api/me` e o cookie de sessão: a conta fica ativa e
// a pessoa já entra. O portal recarrega o AuthContext e vai para `voltar` (passado por `safeVoltar`)
// ou para o quadro. Token, validação e 410: ver `NewPasswordForm`.
import { Link, useNavigate, useSearchParams } from 'react-router';
import { acceptInviteSchema } from '@visitantes/shared/validation';
import { api } from '../api-client';
import { useAuth } from '../auth-context';
import { safeVoltar } from '../auth-paths';
import { PageIntro, TEXT_LINK_CLASS } from '../components/auth-form';
import { NewPasswordForm, type NewPasswordInput } from '../components/new-password-form';

export default function ConvitePage() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const target = safeVoltar(params.get('voltar'));

  const accept = async (input: NewPasswordInput) => {
    await api.post('/api/auth/accept-invite', input, { redirectOn401: false });
    await refresh();
    void navigate(target, { replace: true });
  };

  const loginLink = (
    <p>
      <Link to="/login" className={TEXT_LINK_CLASS}>
        Ir para o login
      </Link>
    </p>
  );

  return (
    <div className="space-y-6">
      <title>Aceitar convite · Visitantes</title>
      <PageIntro title="Aceitar convite">Defina sua senha para o primeiro acesso.</PageIntro>
      <NewPasswordForm
        schema={acceptInviteSchema}
        onSubmit={accept}
        passwordLabel="Senha"
        confirmLabel="Confirme a senha"
        submitLabel="Definir senha e entrar"
        invalidLink={
          <>
            <p>Abra de novo o link do e-mail de convite, com o endereço completo. Se não der certo, peça um novo convite ao Gestor.</p>
            {loginLink}
          </>
        }
        expiredLink={
          <>
            <p>Os convites valem por 7 dias e só podem ser usados uma vez. Se você já criou sua senha, entre normalmente. Se não, peça um novo convite ao Gestor.</p>
            {loginLink}
          </>
        }
      />
    </div>
  );
}
