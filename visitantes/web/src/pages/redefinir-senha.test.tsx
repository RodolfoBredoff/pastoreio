// Página de redefinição de senha: token no fragmento, 204 sem sessão e aviso no login (Req. 3.6, 3.8).
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, type Reply } from '../test/fetch';
import { currentLocation, renderApp } from '../test/render-app';

afterEach(() => {
  vi.unstubAllGlobals();
});

const TOKEN = 'Zz9-_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789ab';
const NO_SESSION = json(401, {});

async function submitNewPassword(password: string) {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Nova senha'), password);
  await user.type(screen.getByLabelText('Confirme a nova senha'), password);
  await user.click(screen.getByRole('button', { name: 'Salvar nova senha' }));
}

function renderReset(reply: Reply, hash = `#t=${TOKEN}`) {
  return renderApp(`/redefinir-senha${hash}`, { 'GET /api/me': NO_SESSION, 'POST /api/auth/reset': reply });
}

describe('/redefinir-senha', () => {
  it('lê o token do fragmento, tira do endereço e, com 204, vai para /login com o aviso', async () => {
    const { calls } = renderReset({ status: 204 });
    expect(await screen.findByRole('heading', { name: 'Redefinir senha' })).toBeInTheDocument();
    await waitFor(() => expect(currentLocation()).toBe('/redefinir-senha'));

    await submitNewPassword('outra-senha-2');
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(currentLocation()).toBe('/login');
    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('Senha redefinida. Entre com a nova senha.');
    expect(notice).toHaveFocus();
    const reset = calls.find((c) => c.path === '/api/auth/reset');
    expect(JSON.parse(reset?.body ?? '')).toEqual({ token: TOKEN, password: 'outra-senha-2' });
  });

  it('410 mostra que o link expirou, com o caminho para pedir outro', async () => {
    renderReset(json(410, { error: 'Este link não é mais válido. Peça uma nova redefinição.' }));
    await submitNewPassword('outra-senha-2');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Este link expirou ou já foi usado');
    expect(alert).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Pedir um novo link' })).toHaveAttribute('href', '/esqueci-senha');
    expect(screen.queryByLabelText('Nova senha')).toBeNull();
  });

  it('sem token mostra "Link inválido ou incompleto", com o caminho para pedir outro', async () => {
    const { calls } = renderReset({ status: 204 }, '');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Link inválido ou incompleto');
    expect(screen.getByRole('link', { name: 'Pedir um novo link' })).toHaveAttribute('href', '/esqueci-senha');
    expect(calls.some((c) => c.path === '/api/auth/reset')).toBe(false);
  });

  it('422 da senha aparece embaixo do campo e o formulário continua', async () => {
    renderReset(json(422, { error: 'Senha deve ter no máximo 200 caracteres', field: 'password' }));
    await submitNewPassword('outra-senha-2');

    const password = await screen.findByLabelText('Nova senha');
    await waitFor(() => expect(password).toHaveAccessibleDescription(/Senha deve ter no máximo 200 caracteres/));
    expect(password).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Salvar nova senha' })).toBeEnabled();
  });
});
