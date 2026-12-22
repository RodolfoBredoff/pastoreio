import { describe, expect, it } from 'vitest';
import { isAuthPath, loginNoticeFrom, loginNoticeState, loginUrl, safeVoltar } from './auth-paths';

describe('safeVoltar', () => {
  it('aceita caminhos da própria origem, com query e fragmento', () => {
    expect(safeVoltar('/usuarios')).toBe('/usuarios');
    expect(safeVoltar('/relatorios?preset=month&tag_ids=a')).toBe('/relatorios?preset=month&tag_ids=a');
    expect(safeVoltar('/tags#topo')).toBe('/tags#topo');
  });

  it.each([
    null,
    undefined,
    '',
    'usuarios',
    'https://evil.example/',
    '//evil.example/x',
    '/\\evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    'javascript:alert(1)',
    '/login',
    '/login?voltar=%2Fx',
    '/convite/',
  ])('troca %j por /', (raw) => {
    expect(safeVoltar(raw)).toBe('/');
  });
});

describe('loginUrl e isAuthPath', () => {
  it('codifica o destino em `voltar` e omite quando é o quadro', () => {
    expect(loginUrl('/usuarios?x=1')).toBe('/login?voltar=%2Fusuarios%3Fx%3D1');
    expect(loginUrl('/')).toBe('/login');
    expect(loginUrl('//evil.example')).toBe('/login');
  });

  it('reconhece as páginas públicas de autenticação', () => {
    expect(['/login', '/convite', '/esqueci-senha', '/redefinir-senha/'].every(isAuthPath)).toBe(true);
    expect(['/', '/usuarios', '/login-x', '/loginx'].some(isAuthPath)).toBe(false);
  });
});

describe('avisos do login', () => {
  it('mostra só avisos conhecidos guardados no state da navegação', () => {
    expect(loginNoticeFrom(loginNoticeState('senha-redefinida'))).toBe('Senha redefinida. Entre com a nova senha.');
    for (const state of [null, undefined, 'senha-redefinida', {}, { notice: 'texto qualquer' }, { notice: 'toString' }]) {
      expect(loginNoticeFrom(state)).toBeNull();
    }
  });
});
