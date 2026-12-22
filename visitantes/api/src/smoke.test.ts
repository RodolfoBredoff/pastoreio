import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it, vi } from 'vitest';

// A primeira subida do PGlite no worker compila o WASM e passa de 20 s com a máquina carregada.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

// Confere que o PGlite (usado nos testes de integração) sobe neste ambiente
// e tem gen_random_uuid(), que o DDL usa como padrão dos ids.
describe('ambiente de testes da API', () => {
  it('PGlite executa SQL e gera uuid', async () => {
    const db = new PGlite();
    try {
      const { rows } = await db.query<{ id: string }>('SELECT gen_random_uuid() AS id');
      expect(rows[0]?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      await db.close();
    }
  });
});
