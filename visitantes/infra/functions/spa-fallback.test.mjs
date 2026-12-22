// Testes da CloudFront Function de fallback da SPA. Rodar na pasta visitantes/infra:
//   node --test functions/spa-fallback.test.mjs
//
// O arquivo da Function não tem export (o runtime do CloudFront não aceita módulos), então ele é
// carregado num contexto isolado do node:vm, como um script, e o handler é lido do escopo global.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const code = readFileSync(new URL('./spa-fallback.js', import.meta.url), 'utf8');
const context = vm.createContext({});
vm.runInContext(code, context, { filename: 'spa-fallback.js' });

function run(uri, querystring = {}) {
  const event = {
    version: '1.0',
    context: { eventType: 'viewer-request' },
    viewer: { ip: '192.0.2.10' },
    request: { method: 'GET', uri, querystring, headers: {}, cookies: {} },
  };
  return context.handler(event);
}

test('rotas da SPA sem extensão vão para /index.html', () => {
  for (const uri of ['/', '/login', '/convite', '/usuarios/2f0c6e1a-8d1b-4c1e-9d5e-1b2c3d4e5f60', '/quadro/']) {
    assert.equal(run(uri).uri, '/index.html', uri);
  }
});

test('arquivos com extensão passam sem mudança', () => {
  for (const uri of ['/index.html', '/assets/index-CBiPlSgV.js', '/assets/index-B3A8Mzmo.css', '/favicon.svg']) {
    assert.equal(run(uri).uri, uri, uri);
  }
});

test('/api e /api/* nunca são reescritos', () => {
  for (const uri of ['/api', '/api/', '/api/me', '/api/health', '/api/visitors/abc/move', '/api/rota-que-nao-existe']) {
    assert.equal(run(uri).uri, uri, uri);
  }
});

test('caminhos que só começam com "api" continuam sendo rotas da SPA', () => {
  assert.equal(run('/apis').uri, '/index.html');
  assert.equal(run('/apiario/x').uri, '/index.html');
});

test('a query string é mantida', () => {
  const querystring = { voltar: { value: '/quadro' } };
  const request = run('/login', querystring);
  assert.equal(request.uri, '/index.html');
  assert.deepEqual(request.querystring, querystring);
});
