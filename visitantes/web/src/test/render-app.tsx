// Renderiza o portal inteiro num caminho, com o `fetch` falso, em StrictMode (como em main.tsx, que
// roda os efeitos duas vezes no desenvolvimento). `currentLocation()` lê caminho, query e fragmento
// atuais do roteador.
import { render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { App } from '../app';
import { installFetch } from './fetch';

function LocationProbe() {
  const location = useLocation();
  // `<span>`, e não `<output>`: o `<output>` tem o papel `status` e se confundiria com os avisos.
  return <span data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</span>;
}

export function renderApp(path: string, routes: Parameters<typeof installFetch>[0]) {
  const fetch = installFetch(routes);
  render(
    <StrictMode>
      <MemoryRouter initialEntries={[path]}>
        <App />
        <LocationProbe />
      </MemoryRouter>
    </StrictMode>,
  );
  return fetch;
}

export function currentLocation(): string | null {
  return screen.getByTestId('location').textContent;
}
