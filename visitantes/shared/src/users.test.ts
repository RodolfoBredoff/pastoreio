import { describe, expect, it } from 'vitest';
import { applyUserChange, canChangeUser } from './users';
import type { UserSummary } from './users';

const g1: UserSummary = { id: 'g1', role: 'gestor', status: 'active' };
const g2: UserSummary = { id: 'g2', role: 'gestor', status: 'active' };
const a1: UserSummary = { id: 'a1', role: 'acolhedor', status: 'active' };

describe('canChangeUser', () => {
  it('protege o último Gestor ativo contra desativar, remover e virar Acolhedor', () => {
    const org = [g1, a1];
    expect(canChangeUser(org, { kind: 'update', userId: 'g1', status: 'deactivated' })).toBe(false);
    expect(canChangeUser(org, { kind: 'remove', userId: 'g1' })).toBe(false);
    expect(canChangeUser(org, { kind: 'update', userId: 'g1', role: 'acolhedor' })).toBe(false);
  });

  it('aceita as mesmas alterações quando sobra outro Gestor ativo', () => {
    const org = [g1, g2, a1];
    expect(canChangeUser(org, { kind: 'update', userId: 'g1', status: 'deactivated' })).toBe(true);
    expect(canChangeUser(org, { kind: 'remove', userId: 'g1' })).toBe(true);
    expect(canChangeUser(org, { kind: 'update', userId: 'g1', role: 'acolhedor' })).toBe(true);
  });

  it('não conta Gestor convidado ou desativado como ativo', () => {
    const org = [g1, { ...g2, status: 'invited' as const }, { id: 'g3', role: 'gestor' as const, status: 'deactivated' as const }];
    expect(canChangeUser(org, { kind: 'remove', userId: 'g1' })).toBe(false);
  });

  it('aceita alterações que não reduzem os Gestores ativos', () => {
    const org = [g1, a1];
    expect(canChangeUser(org, { kind: 'create', user: { id: 'n1', role: 'gestor', status: 'invited' } })).toBe(true);
    expect(canChangeUser(org, { kind: 'update', userId: 'a1', role: 'gestor' })).toBe(true);
    expect(canChangeUser(org, { kind: 'remove', userId: 'a1' })).toBe(true);
    expect(canChangeUser(org, { kind: 'update', userId: 'g1', status: 'active' })).toBe(true);
  });

  it('recusa alterar um usuário que não está na Organização', () => {
    expect(canChangeUser([g1], { kind: 'remove', userId: 'x' })).toBe(false);
    expect(canChangeUser([g1], { kind: 'update', userId: 'x', role: 'gestor' })).toBe(false);
  });
});

describe('applyUserChange', () => {
  it('aplica perfil e status no mesmo update sem mudar os demais usuários', () => {
    const after = applyUserChange([g1, a1], { kind: 'update', userId: 'a1', role: 'gestor', status: 'deactivated' });
    expect(after).toEqual([g1, { id: 'a1', role: 'gestor', status: 'deactivated' }]);
  });
});
