// Página de login (Req. 3.1, 3.2, 3.3).
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GESTOR_ME, json } from '../test/fetch';
import { currentLocation, renderApp } from '../test/render-app';

afterEach(() => {
  vi.unstubAllGlobals();
});

const NO_SESSION = json(401, { error: 'Sua sessão expirou. Entre novamente.' });

/** `GET /api/me` responde 401 até o login dar certo e, depois, o usuário. */
function loginRoutes() {
  let loggedIn = false;
  return {
    'GET /api/me': () => (loggedIn ? json(200, GESTOR_ME) : NO_SESSION),
    'POST /api/auth/login': () => {
      loggedIn = true;
      return json(200, GESTOR_ME);
    },
  };
}

async function fillAndSubmit(email: string, password: string) {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('E-mail'), email);
  await user.type(screen.getByLabelText('Senha'), password);
  await user.click(screen.getByRole('button', { name: 'Entrar' }));
}

describe('/login', () => {
  it('entra, recarrega a sessão e vai para o destino de voltar', async () => {
    const { calls } = renderApp('/login?voltar=%2Frelatorios', loginRoutes());
    await fillAndSubmit('  maria@igreja.org ', 'segredo123');

    expect(await screen.findByRole('heading', { name: 'Relatórios', level: 1 })).toBeInTheDocument();
    expect(currentLocation()).toBe('/relatorios');
    const loginIndex = calls.findIndex((c) => c.method === 'POST' && c.path === '/api/auth/login');
    expect(JSON.parse(calls[loginIndex]?.body ?? '')).toEqual({ email: 'maria@igreja.org', password: 'segredo123' });
    expect(calls.slice(loginIndex + 1).some((c) => c.method === 'GET' && c.path === '/api/me')).toBe(true);
  });

  it('voltar para fora do portal é trocado pelo quadro', async () => {
    renderApp('/login?voltar=%2F%2Fevil.example%2Fx', loginRoutes());
    await fillAndSubmit('maria@igreja.org', 'segredo123');
    expect(await screen.findByRole('heading', { name: 'Quadro', level: 1 })).toBeInTheDocument();
    expect(currentLocation()).toBe('/');
  });

  it.each([
    [401, 'E-mail ou senha inválidos'],
    [429, 'Muitas tentativas. Tente novamente em 15 minutos.'],
  ])('resposta %i mostra a mensagem da API no aviso, com o foco nele', async (status, message) => {
    renderApp('/login', { 'GET /api/me': NO_SESSION, 'POST /api/auth/login': json(status, { error: message }) });
    await fillAndSubmit('maria@igreja.org', 'errada123');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(alert).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeEnabled();
    expect(currentLocation()).toBe('/login');
  });

  it('campos vazios são barrados antes da API, com o foco no campo', async () => {
    const { calls } = renderApp('/login', { 'GET /api/me': NO_SESSION });
    await userEvent.click(await screen.findByRole('button', { name: 'Entrar' }));

    const email = screen.getByLabelText('E-mail');
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAccessibleDescription('Informe o e-mail');
    expect(email).toHaveFocus();
    expect(calls.some((c) => c.path === '/api/auth/login')).toBe(false);
  });

  it('tem autocomplete nos campos e o link para recuperar a senha', async () => {
    renderApp('/login', { 'GET /api/me': NO_SESSION });
    expect(await screen.findByLabelText('E-mail')).toHaveAttribute('autocomplete', 'email');
    expect(screen.getByLabelText('Senha')).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByRole('link', { name: 'Esqueci minha senha' })).toHaveAttribute('href', '/esqueci-senha');
  });

  it('com sessão aberta, vai direto para o quadro', async () => {
    renderApp('/login', { 'GET /api/me': json(200, GESTOR_ME) });
    expect(await screen.findByRole('heading', { name: 'Quadro', level: 1 })).toBeInTheDocument();
    expect(currentLocation()).toBe('/');
  });
});
