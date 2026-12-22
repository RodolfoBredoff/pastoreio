// Página de redefinição de senha: `/redefinir-senha#t=<token>` (Req. 3.6, 3.8).
//
// `POST /api/auth/reset` com `{token, password}` responde 204 e não abre sessão: o portal vai para
// `/login` com o aviso "Senha redefinida. Entre com a nova senha.". Token, validação e 410: ver
// `NewPasswordForm`. Link inválido ou expirado leva a `/esqueci-senha` para pedir outro.
import { Link, useNavigate } from 'react-router';
import { resetPasswordSchema } from '@visitantes/shared/validation';
import { api } from '../api-client';
import { loginNoticeState } from '../auth-paths';
import { PageIntro } from '../components/auth-form';
import { NewPasswordForm, type NewPasswordInput } from '../components/new-password-form';
import { buttonClass } from '../components/ui/button';

export default function RedefinirSenhaPage() {
  const navigate = useNavigate();

  const reset = async (input: NewPasswordInput) => {
    await api.post('/api/auth/reset', input, { redirectOn401: false });
    void navigate('/login', { replace: true, state: loginNoticeState('senha-redefinida') });
  };

  const newLink = (
    <Link to="/esqueci-senha" className={buttonClass({ variant: 'outline', className: 'mt-2 w-full' })}>
      Pedir um novo link
    </Link>
  );

  return (
    <div className="space-y-6">
      <title>Redefinir senha · Visitantes</title>
      <PageIntro title="Redefinir senha">Escolha uma senha nova.</PageIntro>
      <NewPasswordForm
        schema={resetPasswordSchema}
        onSubmit={reset}
        passwordLabel="Nova senha"
        confirmLabel="Confirme a nova senha"
        submitLabel="Salvar nova senha"
        invalidLink={
          <>
            <p>Abra de novo o link do e-mail, com o endereço completo, ou peça um novo link.</p>
            {newLink}
          </>
        }
        expiredLink={
          <>
            <p>Os links de redefinição valem por 1 hora e só podem ser usados uma vez.</p>
            {newLink}
          </>
        }
      />
    </div>
  );
}
