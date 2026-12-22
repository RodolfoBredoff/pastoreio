import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './api-client';
import { AuthProvider, parseMe, useAuth } from './auth-context';
import { ACOLHEDOR_ME, GESTOR_ME, installFetch, json } from './test/fetch';

afterEach(() => {
  vi.unstubAllGlobals();
});

function Probe() {
  const auth = useAuth();
  const location = useLocation();
  return (
    <div>
      <output data-testid="status">{auth.status}</output>
      <output data-testid="user">{auth.user?.name ?? ''}</output>
      <output data-testid="role">{auth.role ?? ''}</output>
      <output data-testid="org">{auth.organization?.name ?? ''}</output>
      <output data-testid="error">{auth.error?.message ?? ''}</output>
      <output data-testid="location">{`${location.pathname}${location.search}`}</output>
      <button type="button" onClick={() => void auth.refresh()}>
        recarregar
      </button>
      <button type="button" onClick={() => void auth.logout().catch(() => {})}>
        sair
      </button>
    </div>
  );
}

function renderAuth(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <Probe />
      </AuthProvider>
    </MemoryRouter>,
  );
}

const text = (id: string) => screen.getByTestId(id).textContent;

describe('AuthContext', () => {
  it('começa em loading e fica authenticated com usuário, perfil e organização de GET /api/me', async () => {
    const { calls } = installFetch({ 'GET /api/me': json(200, GESTOR_ME) });
    renderAuth();
    expect(text('status')).toBe('loading');
    await waitFor(() => expect(text('status')).toBe('authenticated'));
    expect(text('user')).toBe('Maria Gestora');
    expect(text('role')).toBe('gestor');
    expect(text('org')).toBe('Igreja Central');
    expect(calls[0]?.init.credentials).toBe('same-origin');
  });

  it('401 em /api/me deixa unauthenticated, sem erro', async () => {
    installFetch({ 'GET /api/me': json(401, { error: 'Sua sessão expirou. Entre novamente.' }) });
    renderAuth();
    await waitFor(() => expect(text('status')).toBe('unauthenticated'));
    expect(text('error')).toBe('');
    expect(text('user')).toBe('');
  });

  it('501 (rota ainda não implementada) vira error com a mensagem da API, e refresh tenta de novo', async () => {
    let reply = json(501, { error: 'Esta função ainda não está disponível.' });
    installFetch({ 'GET /api/me': () => reply });
    renderAuth();
    await waitFor(() => expect(text('status')).toBe('error'));
    expect(text('error')).toBe('Esta função ainda não está disponível.');

    reply = json(200, ACOLHEDOR_ME);
    await userEvent.click(screen.getByRole('button', { name: 'recarregar' }));
    await waitFor(() => expect(text('status')).toBe('authenticated'));
    expect(text('role')).toBe('acolhedor');
    expect(text('error')).toBe('');
  });

  it('corpo de /api/me em formato inesperado vira error', async () => {
    installFetch({ 'GET /api/me': json(200, { user: { id: 'x', role: 'admin' } }) });
    renderAuth();
    await waitFor(() => expect(text('status')).toBe('error'));
    expect(text('error')).toBe('Resposta inválida do servidor.');
  });

  it('401 em outra chamada da API põe a sessão em unauthenticated', async () => {
    installFetch({ 'GET /api/me': json(200, GESTOR_ME), 'GET /api/users': json(401, {}) });
    renderAuth('/usuarios');
    await waitFor(() => expect(text('status')).toBe('authenticated'));
    await act(async () => {
      await api.get('/api/users').catch(() => {});
    });
    expect(text('status')).toBe('unauthenticated');
  });

  it('logout chama POST /api/auth/logout e vai para /login', async () => {
    const { calls } = installFetch({ 'GET /api/me': json(200, GESTOR_ME), 'POST /api/auth/logout': { status: 204 } });
    renderAuth('/tags');
    await waitFor(() => expect(text('status')).toBe('authenticated'));
    await userEvent.click(screen.getByRole('button', { name: 'sair' }));
    await waitFor(() => expect(text('location')).toBe('/login'));
    expect(text('status')).toBe('unauthenticated');
    const logout = calls.find((c) => c.path === '/api/auth/logout');
    expect(logout?.method).toBe('POST');
    expect(logout?.headers.get('content-type')).toBe('application/json');
  });

  it('logout que falha mantém a sessão e rejeita com ApiError', async () => {
    installFetch({
      'GET /api/me': json(200, GESTOR_ME),
      'POST /api/auth/logout': json(501, { error: 'Esta função ainda não está disponível.' }),
    });
    let logout: (() => Promise<void>) | undefined;
    function Grab() {
      logout = useAuth().logout;
      return null;
    }
    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthProvider>
          <Grab />
          <Probe />
        </AuthProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(text('status')).toBe('authenticated'));
    let error: unknown;
    await act(async () => {
      await logout?.().catch((e: unknown) => {
        error = e;
      });
    });
    expect(error).toBeInstanceOf(ApiError);
    expect(text('status')).toBe('authenticated');
    expect(text('location')).toBe('/');
  });
});

describe('parseMe', () => {
  it('aceita o formato do design e recusa perfil desconhecido', () => {
    expect(parseMe(GESTOR_ME).user.role).toBe('gestor');
    expect(() => parseMe({ ...GESTOR_ME, user: { ...GESTOR_ME.user, role: 'admin' } })).toThrow(ApiError);
    expect(() => parseMe(null)).toThrow(ApiError);
  });
});
