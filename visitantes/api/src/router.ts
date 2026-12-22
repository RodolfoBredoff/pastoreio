// Roteador interno da Lambda: tabela de rotas, lista de rotas públicas e casamento de caminho.
//
// Autenticação por padrão (Req. 16.1, Property 28): toda rota exige sessão, exceto as que estão em
// `PUBLIC_ROUTES`. Esquecer de marcar uma rota nova deixa ela fechada, nunca aberta.
//
// `ROUTES` já tem todos os endpoints do design. Os que ainda não foram implementados respondem 501
// pelo `notImplemented`; cada tarefa seguinte (8.3, 8.4, 9.1, 10.x, 11.x, 13.5, 14.8) troca o handler
// da sua linha. Assim o 404/405 e a exigência de sessão valem desde já para a API inteira.
import { httpError } from './errors.ts';
import type { Headers, HttpResult } from './http.ts';
import type { AuthSession } from './auth/session.ts';
import type { Logger } from './log.ts';
import { login, logout, me } from './routes/auth.ts';
import { acceptInvite, forgotPassword, resetPassword } from './routes/auth-tokens.ts';
import { boardRoute } from './routes/board.ts';
import { health } from './routes/health.ts';
import { previewImportRoute, runImportRoute } from './routes/imports.ts';
import { moveVisitorRoute } from './routes/move.ts';
import { createNoteRoute, updateNoteRoute } from './routes/notes.ts';
import { reportsRoute } from './routes/reports.ts';
import { createStageRoute, deleteStageRoute, reorderStagesRoute, updateStageRoute } from './routes/stages.ts';
import { createTagRoute, deleteTagRoute, listTagsRoute, updateTagRoute } from './routes/tags.ts';
import { createUser, listAssignable, listUsers, removeUser, resendInvite, updateUserRoute } from './routes/users.ts';
import { createVisitorRoute, deleteVisitorRoute, getVisitorRoute, updateVisitorRoute } from './routes/visitors.ts';
import {
  createWorkflowRoute,
  deleteWorkflowRoute,
  listWorkflowsRoute,
  updateWorkflowRoute,
} from './routes/workflows.ts';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export const METHODS: readonly Method[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** Método e padrão de caminho. Segmentos `:nome` casam com qualquer segmento não vazio. */
export type RouteKey = { method: Method; path: string };

export type RouteContext = {
  requestId: string;
  method: Method;
  /** Padrão da rota, por exemplo `/api/visitors/:id`. */
  route: string;
  /** Caminho pedido, sem decodificar. */
  path: string;
  /** Parâmetros do caminho, já decodificados. Ainda não validados: use `idSchema` do `shared`. */
  params: Readonly<Record<string, string>>;
  query: URLSearchParams;
  /** Cabeçalhos em minúsculas, sem `x-origin-verify` e sem `cookie`. */
  headers: Headers;
  /** Corpo JSON já interpretado; `undefined` quando a requisição não tem corpo. Ainda não validado. */
  body: unknown;
  /** Sessão do usuário. `null` só nas rotas de `PUBLIC_ROUTES`. */
  auth: AuthSession | null;
  /** Início da requisição, em epoch ms. */
  now: number;
  /** Logger com o requestId. Passa tudo por `redact`. */
  log: Logger;
};

export type RouteHandler = (ctx: RouteContext) => Promise<HttpResult>;
export type Route = RouteKey & { handler: RouteHandler };

/** Rotas sem sessão (design, "Pipeline de cada requisição"). Todas as outras exigem sessão. */
export const PUBLIC_ROUTES: readonly RouteKey[] = [
  { method: 'POST', path: '/api/auth/login' },
  { method: 'POST', path: '/api/auth/forgot' },
  { method: 'POST', path: '/api/auth/reset' },
  { method: 'POST', path: '/api/auth/accept-invite' },
  { method: 'GET', path: '/api/health' },
];

/** `true` se a rota (método e padrão) está em `publicRoutes`. */
export function isPublicRoute(route: RouteKey, publicRoutes: readonly RouteKey[] = PUBLIC_ROUTES): boolean {
  return publicRoutes.some((p) => p.method === route.method && p.path === route.path);
}

/** Sessão de uma rota autenticada. O pipeline já garante; isto só protege contra uso numa rota pública. */
export function requireSession(ctx: RouteContext): AuthSession {
  if (ctx.auth === null) throw httpError.unauthorized();
  return ctx.auth;
}

/** Handler provisório das rotas que ainda não foram implementadas: 501. */
export const notImplemented: RouteHandler = async () => {
  throw httpError.notImplemented();
};

const r = (method: Method, path: string, handler: RouteHandler = notImplemented): Route => ({ method, path, handler });

/** Endpoints do design (tabela "Endpoints"). */
export const ROUTES: readonly Route[] = [
  r('GET', '/api/health', health),
  // Autenticação (8.3, 8.4)
  r('POST', '/api/auth/login', login),
  r('POST', '/api/auth/logout', logout),
  r('POST', '/api/auth/accept-invite', acceptInvite),
  r('POST', '/api/auth/forgot', forgotPassword),
  r('POST', '/api/auth/reset', resetPassword),
  r('GET', '/api/me', me),
  // Usuários (9.1)
  r('GET', '/api/users', listUsers),
  r('POST', '/api/users', createUser),
  r('GET', '/api/users/assignable', listAssignable),
  r('PATCH', '/api/users/:id', updateUserRoute),
  r('DELETE', '/api/users/:id', removeUser),
  r('POST', '/api/users/:id/invite', resendInvite),
  // Workflows e etapas (10.1)
  r('GET', '/api/workflows', listWorkflowsRoute),
  r('POST', '/api/workflows', createWorkflowRoute),
  r('PATCH', '/api/workflows/:id', updateWorkflowRoute),
  r('DELETE', '/api/workflows/:id', deleteWorkflowRoute),
  r('POST', '/api/workflows/:id/stages', createStageRoute),
  r('PUT', '/api/workflows/:id/stages/order', reorderStagesRoute),
  r('PATCH', '/api/workflows/:id/stages/:stageId', updateStageRoute),
  r('DELETE', '/api/workflows/:id/stages/:stageId', deleteStageRoute),
  // Quadro e visitantes (11.1, 11.2, 11.3)
  r('GET', '/api/workflows/:id/board', boardRoute),
  r('POST', '/api/workflows/:id/visitors', createVisitorRoute),
  r('GET', '/api/visitors/:id', getVisitorRoute),
  r('PATCH', '/api/visitors/:id', updateVisitorRoute),
  r('DELETE', '/api/visitors/:id', deleteVisitorRoute),
  r('POST', '/api/visitors/:id/move', moveVisitorRoute),
  r('POST', '/api/visitors/:id/notes', createNoteRoute),
  r('PATCH', '/api/notes/:id', updateNoteRoute),
  // Tags (10.2)
  r('GET', '/api/tags', listTagsRoute),
  r('POST', '/api/tags', createTagRoute),
  r('PATCH', '/api/tags/:id', updateTagRoute),
  r('DELETE', '/api/tags/:id', deleteTagRoute),
  // Importação (13.5) e relatórios (14.8)
  r('POST', '/api/imports/preview', previewImportRoute),
  r('POST', '/api/imports', runImportRoute),
  r('GET', '/api/reports', reportsRoute),
];

export type RouteMatch =
  | { kind: 'found'; route: Route; params: Record<string, string> }
  | { kind: 'method_not_allowed'; allow: Method[] }
  | { kind: 'not_found' };

/**
 * Procura a rota do método e caminho:
 * - nenhuma rota com esse caminho → `not_found` (404);
 * - caminho existe, mas não com esse método → `method_not_allowed` com os métodos aceitos (405);
 * - mais de uma rota casa com o método: vence a com mais segmentos literais (`/stages/order` ganha
 *   de `/stages/:stageId`).
 * O caminho é comparado sem normalizar: barra no fim, `//` ou maiúsculas diferentes não casam.
 * Parâmetros são decodificados; `%` malformado faz o segmento não casar.
 */
export function matchRoute(routes: readonly Route[], method: string, rawPath: string): RouteMatch {
  const segments = splitPath(rawPath);
  if (segments === null) return { kind: 'not_found' };
  const upper = method.toUpperCase();
  const allow = new Set<Method>();
  let best: { route: Route; params: Record<string, string>; literals: number } | null = null;
  for (const route of routes) {
    const params = matchPath(route.path, segments);
    if (params === null) continue;
    allow.add(route.method);
    if (route.method !== upper) continue;
    const literals = countLiterals(route.path);
    if (best === null || literals > best.literals) best = { route, params, literals };
  }
  if (best !== null) return { kind: 'found', route: best.route, params: best.params };
  if (allow.size > 0) return { kind: 'method_not_allowed', allow: METHODS.filter((m) => allow.has(m)) };
  return { kind: 'not_found' };
}

function splitPath(rawPath: string): string[] | null {
  if (typeof rawPath !== 'string' || !rawPath.startsWith('/')) return null;
  return rawPath.slice(1).split('/');
}

function matchPath(pattern: string, segments: readonly string[]): Record<string, string> | null {
  const parts = pattern.slice(1).split('/');
  if (parts.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    const segment = segments[i] as string;
    if (part.startsWith(':')) {
      if (segment === '') return null;
      const decoded = safeDecode(segment);
      if (decoded === null) return null;
      params[part.slice(1)] = decoded;
    } else if (part !== segment) {
      return null;
    }
  }
  return params;
}

function countLiterals(pattern: string): number {
  return pattern
    .slice(1)
    .split('/')
    .filter((p) => !p.startsWith(':')).length;
}

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}
