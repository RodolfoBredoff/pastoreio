import { describe, expect, it } from 'vitest';
import { isPublicRoute, matchRoute, METHODS, PUBLIC_ROUTES, ROUTES } from './router';

describe('PUBLIC_ROUTES', () => {
  it('são exatamente as rotas públicas do design', () => {
    expect(PUBLIC_ROUTES.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
      [
        'POST /api/auth/login',
        'POST /api/auth/forgot',
        'POST /api/auth/reset',
        'POST /api/auth/accept-invite',
        'GET /api/health',
      ].sort(),
    );
  });

  it('toda rota pública está registrada em ROUTES', () => {
    for (const p of PUBLIC_ROUTES) {
      expect(ROUTES.some((r) => r.method === p.method && r.path === p.path)).toBe(true);
    }
  });

  it('isPublicRoute compara método e padrão; o resto exige sessão', () => {
    expect(isPublicRoute({ method: 'GET', path: '/api/health' })).toBe(true);
    expect(isPublicRoute({ method: 'POST', path: '/api/health' })).toBe(false);
    expect(isPublicRoute({ method: 'POST', path: '/api/auth/logout' })).toBe(false);
    expect(isPublicRoute({ method: 'GET', path: '/api/me' })).toBe(false);
    const privateRoutes = ROUTES.filter((r) => !isPublicRoute(r));
    expect(privateRoutes.length).toBe(ROUTES.length - PUBLIC_ROUTES.length);
  });
});

describe('ROUTES', () => {
  it('não repete método e padrão, usa só métodos conhecidos e caminhos sob /api/', () => {
    const keys = ROUTES.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const r of ROUTES) {
      expect(METHODS).toContain(r.method);
      expect(r.path).toMatch(/^\/api\/[a-z0-9/:_-]+$/i);
    }
  });
});

describe('matchRoute', () => {
  it('acha a rota e decodifica os parâmetros', () => {
    const m = matchRoute(ROUTES, 'GET', '/api/visitors/abc%20d');
    expect(m.kind).toBe('found');
    if (m.kind === 'found') {
      expect(m.route.path).toBe('/api/visitors/:id');
      expect(m.params).toEqual({ id: 'abc d' });
    }
  });

  it('aceita o método em minúsculas', () => {
    expect(matchRoute(ROUTES, 'get', '/api/health').kind).toBe('found');
  });

  it('segmento literal vence parâmetro', () => {
    const order = matchRoute(ROUTES, 'PUT', '/api/workflows/w1/stages/order');
    expect(order.kind === 'found' && order.route.path).toBe('/api/workflows/:id/stages/order');
    const stage = matchRoute(ROUTES, 'PATCH', '/api/workflows/w1/stages/s1');
    expect(stage.kind === 'found' && stage.params).toEqual({ id: 'w1', stageId: 's1' });
    const assignable = matchRoute(ROUTES, 'GET', '/api/users/assignable');
    expect(assignable.kind === 'found' && assignable.route.path).toBe('/api/users/assignable');
  });

  it('404 para caminho desconhecido', () => {
    for (const path of ['/api/nada', '/api', '/', '/api/health/', '/api//health', '/API/health', 'api/health', '']) {
      expect(matchRoute(ROUTES, 'GET', path)).toEqual({ kind: 'not_found' });
    }
    expect(matchRoute(ROUTES, 'GET', '/api/visitors/')).toEqual({ kind: 'not_found' });
    expect(matchRoute(ROUTES, 'GET', '/api/visitors/%E0%A4%A')).toEqual({ kind: 'not_found' });
  });

  it('405 com os métodos aceitos quando o caminho existe com outro método', () => {
    expect(matchRoute(ROUTES, 'POST', '/api/health')).toEqual({ kind: 'method_not_allowed', allow: ['GET'] });
    expect(matchRoute(ROUTES, 'PUT', '/api/visitors/v1')).toEqual({
      kind: 'method_not_allowed',
      allow: ['GET', 'PATCH', 'DELETE'],
    });
    expect(matchRoute(ROUTES, 'OPTIONS', '/api/tags')).toEqual({ kind: 'method_not_allowed', allow: ['GET', 'POST'] });
  });
});
