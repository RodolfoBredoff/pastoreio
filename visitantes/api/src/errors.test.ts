import { loginSchema, visitorCreateSchema } from '@visitantes/shared/validation';
import { describe, expect, it } from 'vitest';
import type { Db, DbConnection } from './db/client';
import { withTx } from './db/retry';
import { assertAllowed, ERROR_MESSAGES, httpError, HttpError, parseOrThrow, toErrorResult } from './errors';

const dbError = (code: string, message = 'erro do servidor') => Object.assign(new Error(message), { code, severity: 'ERROR' });
const body = (e: unknown) => JSON.parse(toErrorResult(e).result.body) as Record<string, unknown>;

describe('toErrorResult', () => {
  it('HttpError usa o status, a mensagem, o campo e os cabeçalhos dele', () => {
    const t = toErrorResult(httpError.validation('E-mail inválido', 'email'));
    expect(t.unexpected).toBe(false);
    expect(t.result.statusCode).toBe(422);
    expect(JSON.parse(t.result.body)).toEqual({ error: 'E-mail inválido', field: 'email' });
    const m = toErrorResult(httpError.methodNotAllowed(['GET', 'POST'])).result;
    expect(m.statusCode).toBe(405);
    expect(m.headers['allow']).toBe('GET, POST');
  });

  it('segue a tabela de erros do design', () => {
    const cases: [HttpError, number, string][] = [
      [httpError.unauthorized(), 401, 'Sua sessão expirou. Entre novamente.'],
      [httpError.originDenied(), 403, 'Acesso negado'],
      [httpError.forbidden(), 403, 'Você não tem permissão para executar esta ação.'],
      [httpError.notFound(), 404, 'Não encontrado'],
      [httpError.conflict(ERROR_MESSAGES.gestorRequired), 409, 'A organização precisa de pelo menos um gestor ativo.'],
      [httpError.gone(ERROR_MESSAGES.inviteLinkInvalid), 410, 'Este link não é mais válido. Peça um novo convite.'],
      [httpError.tooManyRequests(), 429, 'Muitas tentativas. Tente novamente em 15 minutos.'],
      [httpError.busy(), 503, 'O sistema está ocupado. Tente de novo.'],
    ];
    for (const [error, status, message] of cases) {
      const { result } = toErrorResult(error);
      expect(result.statusCode).toBe(status);
      expect(JSON.parse(result.body)).toEqual({ error: message });
    }
  });

  it('ZodError solto vira 422 com mensagem genérica em português', () => {
    let thrown: unknown;
    try {
      loginSchema.parse({});
    } catch (e) {
      thrown = e;
    }
    expect(toErrorResult(thrown).result.statusCode).toBe(422);
    expect(body(thrown)).toEqual({ error: 'Dados inválidos.' });
  });

  it('conflito otimista que sobrou do withTx vira 503', async () => {
    const conflict = dbError('40001', 'change conflicts with another transaction (OC000)');
    const conn: DbConnection = {
      query: async (sql: string) => {
        if (sql === 'COMMIT') throw conflict;
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    };
    const db: Db = { connect: async () => conn };
    const error = await withTx(db, async () => 1, { sleep: async () => {} }).catch((e: unknown) => e);
    expect(error).toBe(conflict);
    const t = toErrorResult(error);
    expect(t.unexpected).toBe(false);
    expect(t.result.statusCode).toBe(503);
    expect(JSON.parse(t.result.body)).toEqual({ error: 'O sistema está ocupado. Tente de novo.' });
  });

  it('23505 vira 409 de nome duplicado e 22P02 vira 404', () => {
    expect(toErrorResult(dbError('23505')).result.statusCode).toBe(409);
    expect(body(dbError('23505'))).toEqual({ error: ERROR_MESSAGES.duplicateName });
    expect(toErrorResult(dbError('22P02', 'invalid input syntax for type uuid: "x"')).result.statusCode).toBe(404);
  });

  it('erro inesperado vira 500 genérico, sem mensagem, pilha nem detalhe', () => {
    const secret = Object.assign(new Error('falhou com fulano@exemplo.com'), {
      code: '23503',
      severity: 'ERROR',
      detail: 'Key (stage_id)=(123) is not present',
    });
    for (const error of [secret, new TypeError('x is undefined'), 'texto', null, { code: 'ECONNRESET' }]) {
      const t = toErrorResult(error);
      expect(t.unexpected).toBe(true);
      expect(t.result.statusCode).toBe(500);
      expect(t.result.body).toBe(JSON.stringify({ error: 'Erro interno. Tente novamente.' }));
    }
  });
});

describe('parseOrThrow', () => {
  it('devolve os dados validados', () => {
    expect(parseOrThrow(loginSchema, { email: 'a@b.com', password: 'x' })).toMatchObject({ email: 'a@b.com' });
  });

  it('lança 422 com a mensagem em português e o campo', () => {
    try {
      parseOrThrow(visitorCreateSchema, { full_name: 'Ana', phone: '123' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(HttpError);
      const t = toErrorResult(e);
      expect(t.result.statusCode).toBe(422);
      expect(JSON.parse(t.result.body)).toEqual({ error: 'Telefone deve ter de 10 a 13 dígitos', field: 'phone' });
    }
  });
});

describe('assertAllowed', () => {
  it('not_found → 404, forbidden → 403, allow passa', () => {
    expect(() => assertAllowed('allow')).not.toThrow();
    expect(() => assertAllowed('not_found')).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => assertAllowed('forbidden')).toThrow(expect.objectContaining({ status: 403 }));
  });
});
