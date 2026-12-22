// Cores da paleta `COLORS` do shared (a mesma da v1) em classes do Tailwind e nomes em português.
// As classes ficam escritas por inteiro para o Tailwind encontrá-las no código. Nada de `style`
// inline: a CSP do portal só aceita estilos da própria origem.
// As etapas usam a mesma paleta; o quadro e a configuração do workflow podem passar a usar este mapa.
import type { Color } from '@visitantes/shared/validation';

export const COLOR_LABELS: Record<Color, string> = {
  slate: 'Cinza',
  blue: 'Azul',
  green: 'Verde',
  yellow: 'Amarelo',
  orange: 'Laranja',
  red: 'Vermelho',
  purple: 'Roxo',
  pink: 'Rosa',
};

export type ColorClasses = {
  /** Selo da tag: fundo claro e texto escuro. */
  badge: string;
  /** Bolinha ou amostra da cor. */
  swatch: string;
};

export const COLOR_CLASSES: Record<Color, ColorClasses> = {
  slate: { badge: 'bg-slate-100 text-slate-800', swatch: 'bg-slate-500' },
  blue: { badge: 'bg-blue-100 text-blue-800', swatch: 'bg-blue-500' },
  green: { badge: 'bg-green-100 text-green-800', swatch: 'bg-green-500' },
  yellow: { badge: 'bg-yellow-100 text-yellow-800', swatch: 'bg-yellow-500' },
  orange: { badge: 'bg-orange-100 text-orange-800', swatch: 'bg-orange-500' },
  red: { badge: 'bg-red-100 text-red-800', swatch: 'bg-red-500' },
  purple: { badge: 'bg-purple-100 text-purple-800', swatch: 'bg-purple-500' },
  pink: { badge: 'bg-pink-100 text-pink-800', swatch: 'bg-pink-500' },
};
