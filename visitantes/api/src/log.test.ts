import { describe, expect, it } from 'vitest';
import { createLogger, errorSummary, isSensitiveKey, redact, REDACTED, scrubText, type LogEntry } from './log';

describe('redact', () => {
  it('mascara as chaves sensíveis do design em qualquer nível e mantém as demais', () => {
    const input = {
      requestId: 'r1',
      route: '/api/users',
      status: 200,
      password: 'hunter22',
      user: { id: 'u1', email: 'ana@exemplo.com', phone: '11987654321', address: 'Rua A, 1', name: 'Ana' },
      list: [{ token: 'abc', ok: true }, { body: '{"x":1}' }, 'solto'],
      headers: { cookie: '__Host-vs=valor-do-cookie', 'x-origin-verify': 'segredo', 'content-type': 'application/json' },
    };
    const out = redact(input);
    expect(out).toEqual({
      requestId: 'r1',
      route: '/api/users',
      status: 200,
      password: REDACTED,
      user: { id: 'u1', email: REDACTED, phone: REDACTED, address: REDACTED, name: 'Ana' },
      list: [{ token: REDACTED, ok: true }, { body: REDACTED }, 'solto'],
      headers: { cookie: REDACTED, 'x-origin-verify': REDACTED, 'content-type': 'application/json' },
    });
    const text = JSON.stringify(out);
    for (const secret of ['hunter22', 'ana@exemplo.com', '11987654321', 'Rua A', 'abc', '{"x":1}', 'valor-do-cookie', 'segredo']) {
      expect(text).not.toContain(secret);
    }
    // A entrada não muda
    expect(input.password).toBe('hunter22');
  });

  it('reconhece variações de nome das chaves sensíveis', () => {
    for (const key of [
      'Password', 'password_hash', 'newPassword', 'senha', 'Set-Cookie', 'cookies', 'session_id', 'sessionId',
      'token_hash', 'accessToken', 'X-Origin-Verify', 'originVerify', 'authorization', 'pepper', 'sessionPepper',
      'email_key', 'E-mail', 'phoneNumber', 'telefone', 'endereco', 'address', 'requestBody', 'secret',
    ]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
    for (const key of ['id', 'requestId', 'route', 'status', 'method', 'durationMs', 'userId', 'orgId', 'name', 'msg']) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
  });

  it('valor sensível de qualquer tipo some, inclusive objeto inteiro', () => {
    expect(redact({ token: { a: 1 }, phone: 11987654321, email: null })).toEqual({
      token: REDACTED,
      phone: REDACTED,
      email: REDACTED,
    });
  });

  it('trata Date, bigint, funções, ciclos e erros', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic['self'] = cyclic;
    const shared = { x: 1 };
    expect(redact({ when: new Date('2026-01-02T03:04:05Z'), n: 10n, f: () => 1, cyclic, twice: [shared, shared] })).toEqual({
      when: '2026-01-02T03:04:05.000Z',
      n: '10',
      f: undefined,
      cyclic: { a: 1, self: '[Circular]' },
      twice: [{ x: 1 }, { x: 1 }],
    });
    const out = redact({ error: new Error('falhou para ana@exemplo.com') }) as { error: Record<string, unknown> };
    expect(out.error['name']).toBe('Error');
    expect(out.error['message']).toBe('falhou para [email]');
    expect(redact('texto')).toBe('texto');
    expect(redact([1, null])).toEqual([1, null]);
  });
});

describe('scrubText e errorSummary', () => {
  it('scrubText mascara e-mails e números de telefone', () => {
    expect(scrubText('contato ana.silva+x@exemplo.com.br ok')).toBe('contato [email] ok');
    expect(scrubText('tel (11) 98765-4321 e +55 11 98765 4321')).toBe('tel [número] e [número]');
    expect(scrubText('etapa 3 de 12')).toBe('etapa 3 de 12');
  });

  it('errorSummary guarda o SQLSTATE e descarta detail, where e hint', () => {
    const error = Object.assign(new Error('duplicate key value violates unique constraint "users_email_key_key"'), {
      code: '23505',
      severity: 'ERROR',
      constraint: 'users_email_key_key',
      table: 'users',
      detail: 'Key (email_key)=(ana@exemplo.com) already exists.',
      where: 'x',
      hint: 'y',
    });
    const summary = errorSummary(error);
    expect(summary).toMatchObject({ name: 'Error', code: '23505', constraint: 'users_email_key_key', table: 'users' });
    expect(summary).not.toHaveProperty('detail');
    expect(summary).not.toHaveProperty('where');
    expect(summary).not.toHaveProperty('hint');
    expect(JSON.stringify(summary)).not.toContain('ana@exemplo.com');
    expect(errorSummary('texto')).toEqual({ name: 'NonError', type: 'string' });
  });
});

describe('createLogger', () => {
  it('passa cada entrada por redact e acrescenta os campos base, o nível e a mensagem', () => {
    const lines: LogEntry[] = [];
    const log = createLogger((e) => lines.push(e), { requestId: 'r1' });
    log.info('request', { status: 200, cookie: 'x' });
    log.error('falhou', { password: 'p' });
    expect(lines).toEqual([
      { requestId: 'r1', status: 200, cookie: REDACTED, level: 'info', msg: 'request' },
      { requestId: 'r1', password: REDACTED, level: 'error', msg: 'falhou' },
    ]);
  });

  it('erro no destino do log não sobe', () => {
    const log = createLogger(() => {
      throw new Error('sem disco');
    });
    expect(() => log.info('x')).not.toThrow();
  });
});
