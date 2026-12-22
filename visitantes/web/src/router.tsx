// Rotas do portal (design, "Portal_Visitantes"):
//
// | Rota                                               | Quem acessa                                   |
// |----------------------------------------------------|-----------------------------------------------|
// | /login, /convite, /esqueci-senha, /redefinir-senha | público                                       |
// | /, /relatorios                                     | Gestor e Acolhedor                            |
// | /importar, /usuarios, /tags                        | só Gestor (Acolhedor vê "Sem permissão")      |
// | qualquer outra                                     | página 404                                    |
//
// Sem sessão, as rotas autenticadas levam a `/login?voltar=<rota>`. As páginas são carregadas sob
// demanda (`lazy`), para que relatórios (recharts) e importação (papaparse, read-excel-file) não pesem
// na primeira carga.
import { lazy } from 'react';
import { Route, Routes } from 'react-router';
import { AppLayout } from './components/layout/app-layout';
import { AuthLayout } from './components/layout/auth-layout';
import { RequireAuth, RequireRole } from './components/route-guards';
import NaoEncontrado from './pages/nao-encontrado';

const Login = lazy(() => import('./pages/login'));
const Convite = lazy(() => import('./pages/convite'));
const EsqueciSenha = lazy(() => import('./pages/esqueci-senha'));
const RedefinirSenha = lazy(() => import('./pages/redefinir-senha'));
const Quadro = lazy(() => import('./pages/quadro'));
const Relatorios = lazy(() => import('./pages/relatorios'));
const Importar = lazy(() => import('./pages/importar'));
const Usuarios = lazy(() => import('./pages/usuarios'));
const Tags = lazy(() => import('./pages/tags'));

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AuthLayout />}>
        <Route path="login" element={<Login />} />
        <Route path="convite" element={<Convite />} />
        <Route path="esqueci-senha" element={<EsqueciSenha />} />
        <Route path="redefinir-senha" element={<RedefinirSenha />} />
      </Route>
      <Route
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Quadro />} />
        <Route path="relatorios" element={<Relatorios />} />
        <Route element={<RequireRole role="gestor" />}>
          <Route path="importar" element={<Importar />} />
          <Route path="usuarios" element={<Usuarios />} />
          <Route path="tags" element={<Tags />} />
        </Route>
      </Route>
      <Route path="*" element={<NaoEncontrado />} />
    </Routes>
  );
}
