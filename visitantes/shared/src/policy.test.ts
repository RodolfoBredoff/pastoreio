import { describe, expect, it } from 'vitest';
import { authorize, MANAGER_ACTIONS, resolveResponsible, VISITOR_ACTIONS } from './policy';
import type { Actor, VisitorRef } from './policy';

const gestor: Actor = { userId: 'g1', orgId: 'org-a', role: 'gestor' };
const acolhedor: Actor = { userId: 'a1', orgId: 'org-a', role: 'acolhedor' };

const visitor = (v: Partial<VisitorRef> = {}): VisitorRef => ({
  orgId: 'org-a',
  responsibleId: null,
  createdBy: null,
  ...v,
});

describe('authorize', () => {
  it('responde not_found para recurso de outra Organização, mesmo para o Gestor e o autor', () => {
    const otherOrg = visitor({ orgId: 'org-b', responsibleId: 'g1', createdBy: 'g1' });
    expect(authorize(gestor, 'visitor.read', otherOrg)).toBe('not_found');
    expect(authorize(gestor, 'workflow.configure', { orgId: 'org-b' })).toBe('not_found');
    expect(authorize(gestor, 'note.edit', { orgId: 'org-b', authorId: 'g1' })).toBe('not_found');
    expect(authorize(acolhedor, 'tag.manage', { orgId: 'org-b' })).toBe('not_found');
  });

  it('libera tudo para o Gestor na própria Organização, exceto editar nota de outro autor', () => {
    for (const action of VISITOR_ACTIONS) {
      expect(authorize(gestor, action, visitor({ responsibleId: 'a1', createdBy: 'a1' }))).toBe('allow');
    }
    for (const action of MANAGER_ACTIONS) {
      expect(authorize(gestor, action)).toBe('allow');
      expect(authorize(gestor, action, { orgId: 'org-a' })).toBe('allow');
    }
    expect(authorize(gestor, 'note.edit', { orgId: 'org-a', authorId: 'g1' })).toBe('allow');
    expect(authorize(gestor, 'note.edit', { orgId: 'org-a', authorId: 'a1' })).toBe('forbidden');
  });

  it('esconde do Acolhedor o visitante de outro Responsável ou sem Responsável', () => {
    for (const responsibleId of ['a2', null]) {
      for (const action of VISITOR_ACTIONS) {
        expect(authorize(acolhedor, action, visitor({ responsibleId, createdBy: 'a1' }))).toBe('not_found');
      }
    }
  });

  it('aplica as regras do Acolhedor no visitante do qual é Responsável', () => {
    const own = visitor({ responsibleId: 'a1', createdBy: 'a1' });
    const assigned = visitor({ responsibleId: 'a1', createdBy: 'g1' });
    expect(authorize(acolhedor, 'visitor.read', assigned)).toBe('allow');
    expect(authorize(acolhedor, 'visitor.move', assigned)).toBe('allow');
    expect(authorize(acolhedor, 'visitor.annotate', assigned)).toBe('allow');
    expect(authorize(acolhedor, 'visitor.edit', own)).toBe('allow');
    expect(authorize(acolhedor, 'visitor.edit', assigned)).toBe('forbidden');
    expect(authorize(acolhedor, 'visitor.edit', visitor({ responsibleId: 'a1', createdBy: null }))).toBe('forbidden');
    expect(authorize(acolhedor, 'visitor.changeResponsible', own)).toBe('forbidden');
    expect(authorize(acolhedor, 'visitor.delete', own)).toBe('forbidden');
  });

  it('proíbe ao Acolhedor as ações de gestão', () => {
    for (const action of MANAGER_ACTIONS) {
      expect(authorize(acolhedor, action)).toBe('forbidden');
      expect(authorize(acolhedor, action, { orgId: 'org-a' })).toBe('forbidden');
    }
  });

  it('deixa editar a nota só para o autor', () => {
    expect(authorize(acolhedor, 'note.edit', { orgId: 'org-a', authorId: 'a1' })).toBe('allow');
    expect(authorize(acolhedor, 'note.edit', { orgId: 'org-a', authorId: 'a2' })).toBe('forbidden');
    expect(authorize(acolhedor, 'note.edit', { orgId: 'org-a', authorId: null })).toBe('forbidden');
    expect(authorize(acolhedor, 'note.edit')).toBe('forbidden');
  });

  it('falha fechada quando uma ação de visitante chega sem visitante', () => {
    expect(authorize(gestor, 'visitor.read')).toBe('not_found');
    expect(authorize(gestor, 'visitor.delete', { orgId: 'org-a' })).toBe('not_found');
    expect(authorize(acolhedor, 'visitor.read', { orgId: 'org-a' })).toBe('not_found');
  });
});

describe('resolveResponsible', () => {
  it('força o próprio Acolhedor como Responsável', () => {
    expect(resolveResponsible(acolhedor, 'a2')).toBe('a1');
    expect(resolveResponsible(acolhedor, null)).toBe('a1');
    expect(resolveResponsible(acolhedor, undefined)).toBe('a1');
  });

  it('usa o pedido do Gestor, ou nenhum', () => {
    expect(resolveResponsible(gestor, 'a2')).toBe('a2');
    expect(resolveResponsible(gestor, null)).toBeNull();
    expect(resolveResponsible(gestor, undefined)).toBeNull();
  });
});
