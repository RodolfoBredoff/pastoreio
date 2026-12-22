// Token dos links de convite e de redefinição de senha, que chega no fragmento: `/convite#t=<token>`
// e `/redefinir-senha#t=<token>` (design, "Autenticação").
//
// O navegador não envia o fragmento ao servidor, então o token não aparece nos logs do CloudFront.
// Ao abrir a página, o portal lê o token uma vez, guarda só na memória (estado do React) e tira o
// fragmento da barra de endereços com `navigate(..., { replace: true })`. No navegador isso é um
// `history.replaceState`: o token não fica no histórico nem vai junto quando a pessoa copia o endereço.
// Usar o `navigate` do React Router, e não `window.history` direto, também apaga o token do
// `location` que o roteador guarda.
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { resetPasswordSchema } from '@visitantes/shared/validation';

/** Nome do parâmetro do fragmento: `#t=<token>`. */
export const TOKEN_PARAM = 't';

/** Formato que a API aceita (o mesmo esquema do convite e da redefinição). */
const tokenSchema = resetPasswordSchema.shape.token;

/** Token de `#t=<token>`, ou `null` se ele falta ou não tem o formato que a API aceita. */
export function tokenFromHash(hash: string): string | null {
  const raw = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash).get(TOKEN_PARAM);
  if (raw === null) return null;
  return tokenSchema.safeParse(raw).success ? raw : null;
}

/**
 * Lê o token do fragmento na primeira renderização e tira o fragmento do endereço, mantendo o caminho,
 * a query (por exemplo, `voltar`) e o `state` da navegação. Devolve `null` sem token válido.
 */
export function useFragmentToken(): string | null {
  const location = useLocation();
  const navigate = useNavigate();
  const [token] = useState(() => tokenFromHash(location.hash));
  const { hash, pathname, search, state } = location;

  useEffect(() => {
    if (hash === '') return;
    void navigate({ pathname, search }, { replace: true, state });
  }, [hash, pathname, search, state, navigate]);

  return token;
}
