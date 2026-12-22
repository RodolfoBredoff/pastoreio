import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.ts';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}'],
      setupFiles: ['./src/test/setup.ts'],
      // As páginas são carregadas sob demanda (lazy) e renderizadas no jsdom: com a máquina
      // carregada, um teste passa dos 5 s padrão. O asyncUtilTimeout fica em src/test/setup.ts.
      testTimeout: 20_000,
      hookTimeout: 20_000,
    },
  }),
);
