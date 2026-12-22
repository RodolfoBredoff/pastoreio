// Itens do menu (lateral a partir de 1024 px, inferior abaixo disso) e quem vê cada um (Req. 9.10).
// As rotas em src/router.tsx usam a mesma regra: os itens `gestorOnly` ficam atrás de <RequireRole role="gestor">.
import type { Role } from '@visitantes/shared/policy';
import type { ComponentType } from 'react';
import { IconBoard, IconChart, IconTag, IconUpload, IconUsers, type IconProps } from '../icons';

export type NavItem = {
  to: string;
  label: string;
  /** Rótulo curto do menu inferior. */
  shortLabel: string;
  icon: ComponentType<IconProps>;
  gestorOnly: boolean;
};

export const NAV_ITEMS: readonly NavItem[] = [
  { to: '/', label: 'Quadro', shortLabel: 'Quadro', icon: IconBoard, gestorOnly: false },
  { to: '/relatorios', label: 'Relatórios', shortLabel: 'Relatórios', icon: IconChart, gestorOnly: false },
  { to: '/importar', label: 'Importar planilha', shortLabel: 'Importar', icon: IconUpload, gestorOnly: true },
  { to: '/usuarios', label: 'Usuários', shortLabel: 'Usuários', icon: IconUsers, gestorOnly: true },
  { to: '/tags', label: 'Tags', shortLabel: 'Tags', icon: IconTag, gestorOnly: true },
];

export function navItemsFor(role: Role): NavItem[] {
  return NAV_ITEMS.filter((item) => !item.gestorOnly || role === 'gestor');
}

export const ROLE_LABELS: Record<Role, string> = {
  gestor: 'Gestor de acolhimento',
  acolhedor: 'Acolhedor',
};
