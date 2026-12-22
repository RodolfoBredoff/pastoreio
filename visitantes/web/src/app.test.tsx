// Rotas por perfil, guardas de sessão e layout (Req. 1.6, 9.10).
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import { LAYOUT_CLASSES } from './components/layout/app-layout';
import { ACOLHEDOR_ME, GESTOR_ME, installFetch, json, type Reply } from './test/fetch';

afterEach(() => {
  vi.unstubAllGlobals();
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function renderApp(path: string, me: Reply) {
  installFetch({ 'GET /api/me': me, 'POST /api/auth/logout': { status: 204 } });
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <LocationProbe />
    </MemoryRouter>,
  );
}

const location = () => screen.getByTestId('location').textContent;
const GESTOR_ONLY = ['Importar planilha', 'Usuários', 'Tags'];
const EVERYONE = ['Quadro', 'Relatórios'];

function menuLinks(name: 'Menu principal' | 'Menu inferior'): string[] {
  const nav = screen.getByRole('navigation', { name });
  return within(nav)
    .getAllByRole('link')
    .map((a) => a.getAttribute('aria-label') ?? a.textContent ?? '');
}

describe('sessão', () => {
  it('mostra "Carregando…" enquanto GET /api/me não responde', () => {
    installFetch({ 'GET /api/me': () => new Promise<Reply>(() => {}) });
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Carregando…');
  });

  it('sem sessão, rota autenticada vai para /login?voltar=<rota com query>', async () => {
    renderApp('/usuarios?status=ativo', json(401, { error: 'Sua sessão expirou. Entre novamente.' }));
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(location()).toBe('/login?voltar=%2Fusuarios%3Fstatus%3Dativo');
  });

  it('sem sessão no quadro vai para /login sem voltar', async () => {
    renderApp('/', json(401, {}));
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(location()).toBe('/login');
  });

  it('erro ao carregar a sessão mostra a mensagem e o botão "Tentar de novo"', async () => {
    renderApp('/', json(501, { error: 'Esta função ainda não está disponível.' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Esta função ainda não está disponível.');
    expect(within(alert).getByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument();
  });

  it('páginas públicas abrem sem sessão', async () => {
    renderApp('/esqueci-senha', json(401, {}));
    expect(await screen.findByRole('heading', { name: 'Esqueci minha senha' })).toBeInTheDocument();
    expect(location()).toBe('/esqueci-senha');
  });

  it('Sair chama o logout e volta para /login', async () => {
    renderApp('/relatorios', json(200, GESTOR_ME));
    await screen.findByRole('heading', { name: 'Relatórios' });
    await userEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Sair' }));
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(location()).toBe('/login');
  });
});

describe('rotas por perfil', () => {
  it('Gestor vê todos os itens nos dois menus e abre as páginas de Gestor', async () => {
    renderApp('/usuarios', json(200, GESTOR_ME));
    expect(await screen.findByRole('heading', { name: 'Usuários', level: 1 })).toBeInTheDocument();
    for (const menu of ['Menu principal', 'Menu inferior'] as const) {
      expect(menuLinks(menu)).toEqual([...EVERYONE, ...GESTOR_ONLY]);
    }
    expect(screen.getByText('Gestor de acolhimento')).toBeInTheDocument();
    expect(screen.getAllByText('Igreja Central').length).toBeGreaterThan(0);
  });

  it('Acolhedor não vê os itens de Gestor em nenhum menu', async () => {
    renderApp('/', json(200, ACOLHEDOR_ME));
    expect(await screen.findByRole('heading', { name: 'Quadro', level: 1 })).toBeInTheDocument();
    for (const menu of ['Menu principal', 'Menu inferior'] as const) {
      expect(menuLinks(menu)).toEqual(EVERYONE);
    }
    expect(screen.getByText('Acolhedor')).toBeInTheDocument();
  });

  it.each(['/usuarios', '/tags', '/importar'])('Acolhedor em %s vê "Sem permissão" e não a página', async (path) => {
    renderApp(path, json(200, ACOLHEDOR_ME));
    expect(await screen.findByRole('heading', { name: 'Sem permissão' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Usuários|Tags|Importar planilha/, level: 1 })).toBeNull();
    expect(location()).toBe(path);
  });

  it('Acolhedor abre o quadro e os relatórios', async () => {
    renderApp('/relatorios', json(200, ACOLHEDOR_ME));
    expect(await screen.findByRole('heading', { name: 'Relatórios', level: 1 })).toBeInTheDocument();
  });

  it('o item da página atual fica marcado com aria-current', async () => {
    renderApp('/relatorios', json(200, GESTOR_ME));
    await screen.findByRole('heading', { name: 'Relatórios', level: 1 });
    const nav = screen.getByRole('navigation', { name: 'Menu principal' });
    expect(within(nav).getByRole('link', { name: 'Relatórios' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Quadro' })).not.toHaveAttribute('aria-current');
  });

  it('caminho desconhecido mostra a página 404, com ou sem sessão', async () => {
    renderApp('/nao-existe', json(401, {}));
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeInTheDocument();
    expect(location()).toBe('/nao-existe');
  });
});

describe('layout responsivo', () => {
  it('menu lateral só a partir de 1024 px (lg) e menu inferior só abaixo disso', async () => {
    renderApp('/', json(200, GESTOR_ME));
    await screen.findByRole('heading', { name: 'Quadro', level: 1 });
    expect(LAYOUT_CLASSES).toEqual({
      sidebar: 'hidden lg:flex',
      mobileHeader: 'lg:hidden',
      bottomNav: 'lg:hidden',
      content: 'pb-24 lg:pb-8',
    });
    const sidebar = screen.getByRole('complementary');
    expect(sidebar).toHaveClass('hidden', 'lg:flex');
    expect(sidebar).toContainElement(screen.getByRole('navigation', { name: 'Menu principal' }));
    expect(screen.getByRole('navigation', { name: 'Menu inferior' })).toHaveClass('lg:hidden', 'fixed', 'bottom-0');
    expect(screen.getByRole('banner')).toHaveClass('lg:hidden');
    expect(screen.getByRole('main').firstElementChild).toHaveClass('pb-24', 'lg:pb-8');
  });
});
