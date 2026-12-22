// Raiz do portal. Precisa estar dentro de um roteador: <BrowserRouter> em main.tsx e
// <MemoryRouter> nos testes.
import { AuthProvider } from './auth-context';
import { AppRoutes } from './router';

export function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}
