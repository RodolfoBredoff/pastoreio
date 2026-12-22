// Página do convite: token no fragmento, senha nova e entrada direta (Req. 3.4, 3.5, 3.8).
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACOLHEDOR_ME, json } from '../test/fetch';
import { currentLocation, renderApp } from '../test/render-app';

afterEach(() => {
  vi.unstubAllGlobals();
});

const TOKEN = 'Ab3_-xYz0123456789abcdefghijklmnopqrstuvwxy';
const NO_SESSION = json(401, {});

async function fillPasswords(password: string, confirm: string) {
  const user = userEvent.setup();
  // `paste` insere o texto de uma vez (emojis incluídos) e dispara um `change` só.
  await user.click(await screen.findByLabelText('Senha'));
  await user.paste(password);
  await user.click(screen.getByLabelText('Confirme a senha'));
  await user.paste(confirm);
  await user.click(screen.getByRole('button', { name: 'Definir senha e entrar' }));
}

describe('/convite', () => {
  it('lê o token do fragmento, tira o fragmento do endereço, define a senha e entra', async () => {
    let activated = false;
    const { calls } = renderApp(`/convite#t=${TOKEN}`, {
      'GET /api/me': () => (activated ? json(200, ACOLHEDOR_ME) : NO_SESSION),
      'POST /api/auth/accept-invite': () => {
        activated = true;
        return json(200, ACOLHEDOR_ME);
      },
    });

    expect(await screen.findByRole('heading', { name: 'Aceitar convite' })).toBeInTheDocument();
    await waitFor(() => expect(currentLocation()).toBe('/convite'));
    expect(screen.getByLabelText('Senha')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('Confirme a senha')).toHaveAttribute('autocomplete', 'new-password');

    await fillPasswords('senha-nova-1', 'senha-nova-1');
    expect(await screen.findByRole('heading', { name: 'Quadro', level: 1 })).toBeInTheDocument();
    expect(currentLocation()).toBe('/');
    const accept = calls.find((c) => c.path === '/api/auth/accept-invite');
    expect(JSON.parse(accept?.body ?? '')).toEqual({ token: TOKEN, password: 'senha-nova-1' });
  });

  it.each(['', '#t=', '#t=curto', '#x=1'])('sem token válido (%j) mostra "Link inválido ou incompleto"', async (hash) => {
    renderApp(`/convite${hash}`, { 'GET /api/me': NO_SESSION });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Link inválido ou incompleto');
    expect(alert).toHaveTextContent(/peça um novo convite ao Gestor/);
    expect(alert).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Ir para o login' })).toHaveAttribute('href', '/login');
    expect(screen.queryByLabelText('Senha')).toBeNull();
    await waitFor(() => expect(currentLocation()).toBe('/convite'));
  });

  it('senha curta (em pontos de código) ou diferente da confirmação não vai para a API', async () => {
    const { calls } = renderApp(`/convite#t=${TOKEN}`, { 'GET /api/me': NO_SESSION });

    // 7 emojis são 14 unidades UTF-16, mas 7 caracteres: curta demais.
    await fillPasswords('🙂'.repeat(7), '🙂'.repeat(7));
    const password = screen.getByLabelText('Senha');
    expect(password).toHaveAttribute('aria-invalid', 'true');
    expect(password).toHaveAccessibleDescription(/Senha deve ter pelo menos 8 caracteres/);
    expect(password).toHaveFocus();

    // 8 emojis passam no tamanho; a confirmação diferente é barrada.
    await userEvent.clear(password);
    await userEvent.clear(screen.getByLabelText('Confirme a senha'));
    await fillPasswords('🙂'.repeat(8), '🙂'.repeat(7));
    const confirm = screen.getByLabelText('Confirme a senha');
    expect(confirm).toHaveAccessibleDescription('As senhas não conferem');
    expect(confirm).toHaveFocus();
    expect(screen.getByLabelText('Senha')).not.toHaveAttribute('aria-invalid');

    expect(calls.some((c) => c.path === '/api/auth/accept-invite')).toBe(false);
  });

  it('410 mostra que o link expirou e pede um novo convite ao Gestor', async () => {
    renderApp(`/convite#t=${TOKEN}`, {
      'GET /api/me': NO_SESSION,
      'POST /api/auth/accept-invite': json(410, { error: 'Este link não é mais válido. Peça um novo convite.' }),
    });
    await fillPasswords('senha-nova-1', 'senha-nova-1');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Este link expirou ou já foi usado');
    expect(alert).toHaveTextContent(/peça um novo convite ao Gestor/);
    expect(alert).toHaveFocus();
    expect(screen.queryByLabelText('Senha')).toBeNull();
    expect(currentLocation()).toBe('/convite');
  });
});
