// Caminhos das páginas de autenticação, o parâmetro `voltar` do login e os avisos que o login mostra.
//
// Usado pelo api-client (não redireciona num 401 que acontece nessas páginas), pelas guardas de rota
// e pelas páginas de login e de convite, que passam `voltar` por `safeVoltar` antes de navegar.

/** Páginas públicas de autenticação. */
export const AUTH_PATHS = ['/login', '/convite', '/esqueci-senha', '/redefinir-senha'] as const;

/** `true` para `/login`, `/convite`, `/esqueci-senha` e `/redefinir-senha` (com ou sem `/` no fim). */
export function isAuthPath(pathname: string): boolean {
  const normalized = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  return (AUTH_PATHS as readonly string[]).includes(normalized);
}

/** Base fictícia só para interpretar caminhos relativos com `URL`. */
const BASE = 'https://portal.invalid';

/**
 * Destino seguro para depois do login: um caminho da própria origem, como `/usuarios?x=1`.
 * Devolve `/` para vazio, URL absoluta, `//host`, barra invertida, caracteres de controle
 * (o parser de URL apaga tabulações e quebras de linha, o que transformaria `/\t/host` em `//host`)
 * e para as próprias páginas de autenticação, que causariam um laço.
 */
export function safeVoltar(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return '/';
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return '/';
  }
  if (url.origin !== BASE) return '/';
  if (isAuthPath(url.pathname)) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}

/** `/login`, ou `/login?voltar=<caminho>` quando há para onde voltar além do quadro. */
export function loginUrl(voltar?: string | null): string {
  const target = safeVoltar(voltar);
  return target === '/' ? '/login' : `/login?voltar=${encodeURIComponent(target)}`;
}

/**
 * Avisos que outra página pode pedir ao `/login` pelo `state` da navegação, por exemplo
 * `navigate('/login', { state: loginNoticeState('senha-redefinida') })`. O texto fica aqui, e não no
 * `state`, para o login só mostrar mensagens conhecidas.
 */
export const LOGIN_NOTICES = {
  'senha-redefinida': 'Senha redefinida. Entre com a nova senha.',
} as const;

export type LoginNotice = keyof typeof LOGIN_NOTICES;

export function loginNoticeState(notice: LoginNotice): { notice: LoginNotice } {
  return { notice };
}

/** Texto do aviso guardado no `state` da navegação, ou `null` se não houver um aviso conhecido. */
export function loginNoticeFrom(state: unknown): string | null {
  if (typeof state !== 'object' || state === null) return null;
  const notice = (state as { notice?: unknown }).notice;
  return typeof notice === 'string' && Object.hasOwn(LOGIN_NOTICES, notice) ? LOGIN_NOTICES[notice as LoginNotice] : null;
}
