import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, errorMessage, MESSAGES, setUnauthorizedHandler } from './api-client';
import { installFetch, json } from './test/fetch';

let restoreHandler: () => void = () => {};
const onUnauthorized = vi.fn<(voltar: string) => void>();

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  restoreHandler = setUnauthorizedHandler(onUnauthorized);
});

afterEach(() => {
  restoreHandler();
  onUnauthorized.mockReset();
  vi.unstubAllGlobals();
});

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => {
      throw new Error('esperava erro');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('api-client: pedidos', () => {
  it('GET na mesma origem, com cookie, Accept JSON e sem Content-Type; devolve o JSON', async () => {
    const { calls } = installFetch({ 'GET /api/workflows': json(200, [{ id: 'w1' }]) });
    await expect(api.get('/api/workflows')).resolves.toEqual([{ id: 'w1' }]);
    const [call] = calls;
    expect(call?.init.credentials).toBe('same-origin');
    expect(call?.headers.get('accept')).toBe('application/json');
    expect(call?.headers.has('content-type')).toBe(false);
    expect(call?.body).toBeUndefined();
  });

  it('monta a query: omite vazios e repete a chave dos arrays', async () => {
    const { calls } = installFetch({ 'GET /api/reports': json(200, {}) });
    await api.get('/api/reports', { query: { tag_ids: ['a', 'b'], preset: 'month', responsible_id: undefined, x: null } });
    expect(calls[0]?.url).toBe('/api/reports?tag_ids=a&tag_ids=b&preset=month');
  });

  it('POST com corpo vai como JSON com Content-Type: application/json', async () => {
    const { calls } = installFetch({ 'POST /api/visitors/v1/move': json(200, { id: 'v1' }) });
    await api.post('/api/visitors/v1/move', { stage_id: 's2' });
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
    expect(calls[0]?.body).toBe('{"stage_id":"s2"}');
  });

  it('métodos que alteram dados levam Content-Type mesmo sem corpo (a API responde 415 sem ele)', async () => {
    const { calls } = installFetch({
      'POST /api/users/u1/invite': { status: 204 },
      'DELETE /api/tags/t1': { status: 204 },
      'PATCH /api/notes/n1': json(200, {}),
      'PUT /api/workflows/w1/stages/order': json(200, {}),
    });
    await expect(api.post('/api/users/u1/invite')).resolves.toBeUndefined();
    await expect(api.delete('/api/tags/t1')).resolves.toBeUndefined();
    await api.patch('/api/notes/n1', { body: 'x' });
    await api.put('/api/workflows/w1/stages/order', { stage_ids: [] });
    expect(calls.map((c) => [c.method, c.headers.get('content-type')])).toEqual([
      ['POST', 'application/json'],
      ['DELETE', 'application/json'],
      ['PATCH', 'application/json'],
      ['PUT', 'application/json'],
    ]);
  });

  it('recusa caminho fora de /api/', async () => {
    installFetch({});
    await expect(api.get('https://exemplo.com/api/x')).rejects.toThrow('/api/');
  });
});

describe('api-client: erros', () => {
  it('422 traz a mensagem e o campo do corpo da API', async () => {
    installFetch({
      'POST /api/workflows/w1/visitors': json(422, { error: 'Telefone deve ter de 10 a 13 dígitos', field: 'phone' }),
    });
    const error = await rejection(api.post('/api/workflows/w1/visitors', { full_name: 'Ana', phone: '1' }));
    expect(error).toMatchObject({ status: 422, message: 'Telefone deve ter de 10 a 13 dígitos', field: 'phone' });
    expect(errorMessage(error)).toBe('Telefone deve ter de 10 a 13 dígitos');
  });

  it('403 e 409 usam a mensagem da API, sem campo', async () => {
    installFetch({
      'DELETE /api/visitors/v1': json(403, { error: 'Você não tem permissão para executar esta ação.' }),
      'POST /api/tags': json(409, { error: 'Já existe um workflow, etapa ou tag com este nome' }),
    });
    expect(await rejection(api.delete('/api/visitors/v1'))).toMatchObject({ status: 403, field: null });
    expect((await rejection(api.post('/api/tags', { name: 'Jovem' }))).message).toBe(
      'Já existe um workflow, etapa ou tag com este nome',
    );
  });

  it('503 sempre mostra "O sistema está ocupado. Tente de novo."', async () => {
    installFetch({
      'GET /api/a': json(503, { error: 'O sistema está ocupado. Tente de novo.' }),
      'GET /api/b': json(503, { message: 'Service Unavailable' }),
    });
    expect((await rejection(api.get('/api/a'))).message).toBe('O sistema está ocupado. Tente de novo.');
    expect(await rejection(api.get('/api/b'))).toMatchObject({ status: 503, message: MESSAGES.busy });
  });

  it('corpo sem `error` (HTML do CloudFront, JSON do API Gateway) usa a mensagem padrão do status', async () => {
    installFetch({
      'GET /api/a': { status: 502, text: '<html>Bad Gateway</html>', contentType: 'text/html' },
      'GET /api/b': json(429, { message: 'Too Many Requests' }),
      'GET /api/c': { status: 404 },
    });
    expect((await rejection(api.get('/api/a'))).message).toBe(MESSAGES.internal);
    expect((await rejection(api.get('/api/b'))).message).toBe(MESSAGES.tooManyRequests);
    expect((await rejection(api.get('/api/c'))).message).toBe('Não encontrado');
  });

  it('falha de rede vira ApiError com status 0 e mensagem em português', async () => {
    installFetch({ 'GET /api/workflows': { networkError: true } });
    expect(await rejection(api.get('/api/workflows'))).toMatchObject({ status: 0, message: MESSAGES.network });
  });

  it('resposta 200 que não é JSON vira erro de resposta inválida', async () => {
    installFetch({ 'GET /api/workflows': { status: 200, text: '<html></html>', contentType: 'text/html' } });
    expect((await rejection(api.get('/api/workflows'))).message).toBe(MESSAGES.invalidResponse);
  });

  it('cancelamento pelo signal é repassado como AbortError', async () => {
    const abort = new DOMException('Aborted', 'AbortError');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abort));
    await expect(api.get('/api/reports', { signal: new AbortController().signal })).rejects.toBe(abort);
  });
});

describe('api-client: 401', () => {
  it('avisa o handler com a rota atual (caminho e query, sem o fragmento) e rejeita com 401', async () => {
    window.history.replaceState(null, '', '/usuarios?status=ativo#t=segredo');
    installFetch({ 'GET /api/users': json(401, { error: 'Sua sessão expirou. Entre novamente.' }) });
    const error = await rejection(api.get('/api/users'));
    expect(error).toMatchObject({ status: 401, message: 'Sua sessão expirou. Entre novamente.' });
    expect(onUnauthorized).toHaveBeenCalledExactlyOnceWith('/usuarios?status=ativo');
  });

  it('não avisa em /api/me (carga inicial), em /api/auth/* (senha errada) nem com redirectOn401: false', async () => {
    window.history.replaceState(null, '', '/relatorios');
    installFetch({
      'GET /api/me': json(401, { error: 'Sua sessão expirou. Entre novamente.' }),
      'POST /api/auth/login': json(401, { error: 'E-mail ou senha inválidos' }),
      'GET /api/reports': json(401, {}),
    });
    await rejection(api.get('/api/me'));
    expect((await rejection(api.post('/api/auth/login', { email: 'a@b.c', password: 'x' }))).message).toBe(
      'E-mail ou senha inválidos',
    );
    await rejection(api.get('/api/reports', { redirectOn401: false }));
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('não avisa quando o usuário já está numa página de autenticação', async () => {
    window.history.replaceState(null, '', '/convite');
    installFetch({ 'GET /api/workflows': json(401, {}) });
    expect((await rejection(api.get('/api/workflows'))).message).toBe(MESSAGES.unauthorized);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
