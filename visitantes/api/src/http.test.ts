import { describe, expect, it } from 'vitest';
import {
  cookieValue,
  errorJson,
  isJsonContentType,
  isStateChangingMethod,
  json,
  normalizeHeaders,
  rawBody,
  requestCookies,
  type HttpEvent,
} from './http';

const event = (extra: Partial<HttpEvent> = {}): HttpEvent => ({
  rawPath: '/api/x',
  requestContext: { http: { method: 'POST' } },
  ...extra,
});

describe('isJsonContentType', () => {
  it('aceita application/json com ou sem parâmetros, sem diferença de maiúsculas', () => {
    expect(isJsonContentType('application/json')).toBe(true);
    expect(isJsonContentType('application/json; charset=utf-8')).toBe(true);
    expect(isJsonContentType(' Application/JSON ;charset=UTF-8')).toBe(true);
  });

  it('recusa outros tipos e ausência', () => {
    for (const value of [
      undefined,
      '',
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=x',
      'text/json',
      'application/vnd.api+json',
      'application/jsonp',
    ]) {
      expect(isJsonContentType(value)).toBe(false);
    }
  });
});

describe('isStateChangingMethod', () => {
  it('GET, HEAD e OPTIONS não alteram; o resto altera', () => {
    expect(['GET', 'head', 'OPTIONS'].map(isStateChangingMethod)).toEqual([false, false, false]);
    expect(['POST', 'PUT', 'patch', 'DELETE', 'TRACE', ''].map(isStateChangingMethod)).toEqual([
      true, true, true, true, true, true,
    ]);
  });
});

describe('normalizeHeaders', () => {
  it('põe os nomes em minúsculas, ignora undefined e junta repetidos com ", "', () => {
    expect(normalizeHeaders({ 'Content-Type': 'application/json', 'X-A': undefined, 'x-b': '1', 'X-B': '2' })).toEqual({
      'content-type': 'application/json',
      'x-b': '1, 2',
    });
    expect(normalizeHeaders(undefined)).toEqual({});
  });
});

describe('rawBody', () => {
  it('devolve o texto, decodifica base64 e trata vazio como ausente', () => {
    expect(rawBody(event({ body: '{"a":1}' }))).toBe('{"a":1}');
    expect(rawBody(event({ body: Buffer.from('{"á":1}').toString('base64'), isBase64Encoded: true }))).toBe('{"á":1}');
    expect(rawBody(event({ body: '' }))).toBeUndefined();
    expect(rawBody(event())).toBeUndefined();
  });
});

describe('cookies', () => {
  it('lê de event.cookies e do cabeçalho cookie, e devolve o primeiro valor do nome', () => {
    const cookies = requestCookies(event({ cookies: ['a=1', '__Host-vs=tok'] }), { cookie: 'b=2; __Host-vs=outro' });
    expect(cookies).toEqual(['a=1', '__Host-vs=tok', 'b=2', '__Host-vs=outro']);
    expect(cookieValue(cookies, '__Host-vs')).toBe('tok');
    expect(cookieValue(cookies, 'b')).toBe('2');
    expect(cookieValue(cookies, 'c')).toBeUndefined();
    expect(cookieValue(['=x', 'semvalor'], 'semvalor')).toBeUndefined();
  });
});

describe('respostas JSON', () => {
  it('json e errorJson usam JSON sem cache', () => {
    const ok = json(200, { ok: true });
    expect(ok).toEqual({
      statusCode: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      body: '{"ok":true}',
    });
    expect(JSON.parse(errorJson(422, 'E-mail inválido', { field: 'email' }).body)).toEqual({
      error: 'E-mail inválido',
      field: 'email',
    });
    expect(JSON.parse(errorJson(404, 'Não encontrado').body)).toEqual({ error: 'Não encontrado' });
  });
});
