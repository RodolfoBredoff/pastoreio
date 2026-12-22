import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // PGlite com as migrations do Pastoreio leva cerca de 1 s para subir
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
