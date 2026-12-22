// Página "Esqueci minha senha" (Req. 3.6).
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MESSAGES } from '../api-client';
import { json, type Reply } from '../test/fetch';
import { renderApp } from '../test/render-app';

afterEach(() => {
  vi.unstubAllGlobals();
});

const NO_SESSION = json(401, {});
const NEUTRAL = 'Se o e-mail estiver cadastrado, enviaremos um link para você criar uma senha nova.';

async function submitEmail(email: string) {
  const user = userEvent.setup();
  if (email !== '') await user.type(await screen.findByLabelText('E-mail'), email);
  await user.click(await screen.findByRole('button', { name: 'Enviar link' }));
}

describe('/esqueci-senha', () => {
  it.each<[string, Reply]>([
    ['202 sem corpo', { status: 202 }],
    ['202 com {}', json(202, {})],
  ])('mostra a mesma confirmação neutra (%s), com o foco nela', async (_, reply) => {
    const { calls } = renderApp('/esqueci-senha', { 'GET /api/me': NO_SESSION, 'POST /api/auth/forgot': reply });
    await submitEmail(' alguem@igreja.org ');

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(NEUTRAL);
    expect(status).toHaveFocus();
    expect(screen.queryByLabelText('E-mail')).toBeNull();
    expect(screen.getByRole('link', { name: 'Voltar para o login' })).toHaveAttribute('href', '/login');
    const forgot = calls.find((c) => c.path === '/api/auth/forgot');
    expect(JSON.parse(forgot?.body ?? '')).toEqual({ email: 'alguem@igreja.org' });
  });

  it('e-mail vazio é barrado antes da API', async () => {
    const { calls } = renderApp('/esqueci-senha', { 'GET /api/me': NO_SESSION });
    await submitEmail('');

    const email = screen.getByLabelText('E-mail');
    expect(email).toHaveAccessibleDescription('Informe o e-mail');
    expect(email).toHaveFocus();
    expect(email).toHaveAttribute('autocomplete', 'email');
    expect(calls.some((c) => c.path === '/api/auth/forgot')).toBe(false);
  });

  it('falha de rede mostra o erro e mantém o formulário', async () => {
    renderApp('/esqueci-senha', { 'GET /api/me': NO_SESSION, 'POST /api/auth/forgot': { networkError: true } });
    await submitEmail('alguem@igreja.org');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(MESSAGES.network);
    expect(alert).toHaveFocus();
    expect(screen.queryByText(NEUTRAL, { exact: false })).toBeNull();
    expect(screen.getByLabelText('E-mail')).toHaveValue('alguem@igreja.org');
  });
});
