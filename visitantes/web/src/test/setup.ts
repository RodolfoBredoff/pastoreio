import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// Com a suíte inteira rodando em paralelo, a primeira carga de uma página (lazy) passa de 1 s,
// o limite padrão de findBy* e waitFor. Só afeta quanto se espera; um teste que passa não fica mais lento.
// Fica abaixo do testTimeout de 20 s (vitest.config.ts).
configure({ asyncUtilTimeout: 10_000 });

// Sem globals do vitest, a limpeza automática do Testing Library não é registrada.
afterEach(() => {
  cleanup();
});
