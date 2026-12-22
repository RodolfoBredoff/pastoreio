// `fetch` falso para os testes do portal: responde por "MÉTODO /caminho" (sem a query) e guarda as chamadas.
// Rota sem resposta configurada falha o teste com uma mensagem clara.
import { vi } from 'vitest';

export type Reply = { status: number; body?: unknown; text?: string; contentType?: string } | { networkError: true };

export type Call = { method: string; url: string; path: string; headers: Headers; body: string | undefined; init: RequestInit };

type Handler = Reply | ((call: Call) => Reply | Promise<Reply>);

export function json(status: number, body?: unknown): Reply {
  return { status, body };
}

export function installFetch(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.split('?', 1)[0] ?? url;
    const call: Call = {
      method,
      url,
      path,
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? init.body : undefined,
      init,
    };
    calls.push(call);
    const handler = routes[`${method} ${path}`];
    if (handler === undefined) throw new Error(`fetch sem resposta configurada: ${method} ${path}`);
    const reply = typeof handler === 'function' ? await handler(call) : handler;
    if ('networkError' in reply) throw new TypeError('Failed to fetch');
    const noBody = reply.status === 204 || (reply.body === undefined && reply.text === undefined);
    const text = reply.text ?? (reply.body === undefined ? '' : JSON.stringify(reply.body));
    return new Response(noBody ? null : text, {
      status: reply.status,
      headers: { 'content-type': reply.contentType ?? 'application/json; charset=utf-8' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

export const GESTOR_ME = {
  user: { id: 'u-gestor', name: 'Maria Gestora', email: 'maria@igreja.org', role: 'gestor' },
  organization: { id: 'org-1', name: 'Igreja Central' },
};

export const ACOLHEDOR_ME = {
  user: { id: 'u-acolhedor', name: 'João Acolhedor', email: 'joao@igreja.org', role: 'acolhedor' },
  organization: { id: 'org-1', name: 'Igreja Central' },
};
