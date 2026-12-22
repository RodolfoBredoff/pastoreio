// CloudFront Function (viewer-request, runtime cloudfront-js-2.0) do comportamento padrão (S3).
//
// Fallback da SPA: se o último segmento do caminho não tem extensão (/, /login, /usuarios/<id>),
// a requisição vira /index.html e o React Router resolve a rota no navegador. Arquivos
// (/assets/index-abc.js, /favicon.svg) passam sem mudança; se não existirem, o S3 responde erro.
// A query string não é alterada.
//
// /api/* tem comportamento próprio no CloudFront (API Gateway) e nem passa por aqui. A checagem
// abaixo é uma segunda trava: se esta Function for associada por engano ao /api/*, os 404 da API
// continuam sendo 404 e não viram index.html.
//
// Testes: node --test functions/spa-fallback.test.mjs (na pasta visitantes/infra)
function handler(event) {
  var request = event.request;
  var uri = request.uri;

  if (uri === '/api' || uri.indexOf('/api/') === 0) {
    return request;
  }

  var lastSegment = uri.substring(uri.lastIndexOf('/') + 1);
  if (lastSegment.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}
