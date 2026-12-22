import { describe, expect, it } from 'vitest';
import { normalizeHeaders } from '../http';
import { allowedOriginFromEnv, constantTimeEqual, DEFAULT_ALLOWED_ORIGIN, originGuard } from './origin-guard';

const SECRET = 's3cr3t-valor-do-ssm';
const ORIGIN = 'https://visitantes.skillia.click';
const config = { secret: SECRET, allowedOrigin: ORIGIN };

const guard = (method: string, headers: Record<string, string | undefined>) =>
  originGuard({ method, headers: normalizeHeaders(headers) }, config);

describe('originGuard', () => {
  it('aceita GET com o segredo, sem exigir Origin', () => {
    expect(guard('GET', { 'x-origin-verify': SECRET })).toBe(true);
    expect(guard('HEAD', { 'x-origin-verify': SECRET })).toBe(true);
    expect(guard('OPTIONS', { 'x-origin-verify': SECRET })).toBe(true);
  });

  it('recusa sem o segredo, com segredo errado, vazio ou com prefixo do segredo', () => {
    expect(guard('GET', {})).toBe(false);
    expect(guard('GET', { 'x-origin-verify': 'outro' })).toBe(false);
    expect(guard('GET', { 'x-origin-verify': '' })).toBe(false);
    expect(guard('GET', { 'x-origin-verify': SECRET.slice(0, -1) })).toBe(false);
    expect(guard('GET', { 'x-origin-verify': `${SECRET} ` })).toBe(false);
  });

  it('acha o cabeçalho com qualquer grafia do nome', () => {
    expect(guard('GET', { 'X-Origin-Verify': SECRET })).toBe(true);
    expect(guard('POST', { 'X-ORIGIN-VERIFY': SECRET, Origin: ORIGIN })).toBe(true);
  });

  it('cabeçalho repetido com grafias diferentes não vale como segredo', () => {
    expect(guard('GET', { 'x-origin-verify': SECRET, 'X-Origin-Verify': SECRET })).toBe(false);
  });

  it('nos métodos que alteram dados exige Origin exatamente igual ao do portal', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post']) {
      expect(guard(method, { 'x-origin-verify': SECRET, origin: ORIGIN })).toBe(true);
      expect(guard(method, { 'x-origin-verify': SECRET })).toBe(false);
      expect(guard(method, { 'x-origin-verify': SECRET, origin: `${ORIGIN}/` })).toBe(false);
      expect(guard(method, { 'x-origin-verify': SECRET, origin: 'http://visitantes.skillia.click' })).toBe(false);
      expect(guard(method, { 'x-origin-verify': SECRET, origin: 'https://VISITANTES.skillia.click' })).toBe(false);
      expect(guard(method, { 'x-origin-verify': SECRET, origin: 'https://evil.example' })).toBe(false);
      expect(guard(method, { 'x-origin-verify': SECRET, origin: 'null' })).toBe(false);
      // Origin certo não dispensa o segredo
      expect(guard(method, { origin: ORIGIN })).toBe(false);
    }
  });

  it('método desconhecido é tratado como alteração de dados', () => {
    expect(guard('PROPFIND', { 'x-origin-verify': SECRET })).toBe(false);
    expect(guard('PROPFIND', { 'x-origin-verify': SECRET, origin: ORIGIN })).toBe(true);
  });

  it('segredo configurado vazio recusa tudo', () => {
    const headers = normalizeHeaders({ 'x-origin-verify': '' });
    expect(originGuard({ method: 'GET', headers }, { secret: '', allowedOrigin: ORIGIN })).toBe(false);
  });

  it('origem configurada vazia recusa os métodos que alteram dados', () => {
    const headers = normalizeHeaders({ 'x-origin-verify': SECRET, origin: '' });
    expect(originGuard({ method: 'POST', headers }, { secret: SECRET, allowedOrigin: '' })).toBe(false);
  });
});

describe('constantTimeEqual', () => {
  it('compara textos de qualquer tamanho', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(true);
    expect(constantTimeEqual('ação', 'ação')).toBe(true);
  });
});

describe('allowedOriginFromEnv', () => {
  it('usa ALLOWED_ORIGIN e, se vazia, a origem de produção', () => {
    expect(allowedOriginFromEnv({ ALLOWED_ORIGIN: 'https://x.example' })).toBe('https://x.example');
    expect(allowedOriginFromEnv({ ALLOWED_ORIGIN: '  ' })).toBe(DEFAULT_ALLOWED_ORIGIN);
    expect(allowedOriginFromEnv({})).toBe(DEFAULT_ALLOWED_ORIGIN);
    expect(DEFAULT_ALLOWED_ORIGIN).toBe(ORIGIN);
  });
});
