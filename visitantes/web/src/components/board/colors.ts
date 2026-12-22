// Classes do Tailwind para cada cor da paleta de etapas e tags (`COLORS` do shared, a mesma da v1).
// As strings ficam inteiras aqui porque o Tailwind só gera as classes que encontra escritas no código.
import type { Color } from '@visitantes/shared/validation';

export type ColorClasses = {
  /** Cabeçalho da coluna da etapa. */
  header: string;
  /** Bolinha de cor (filtro de tags, legenda). */
  dot: string;
  /** Selo de tag no card. */
  badge: string;
};

export const COLOR_CLASSES: Record<Color, ColorClasses> = {
  slate: { header: 'bg-slate-100 text-slate-800', dot: 'bg-slate-500', badge: 'border-slate-200 bg-slate-100 text-slate-800' },
  blue: { header: 'bg-blue-100 text-blue-800', dot: 'bg-blue-500', badge: 'border-blue-200 bg-blue-100 text-blue-800' },
  green: { header: 'bg-green-100 text-green-800', dot: 'bg-green-500', badge: 'border-green-200 bg-green-100 text-green-800' },
  yellow: {
    header: 'bg-yellow-100 text-yellow-800',
    dot: 'bg-yellow-500',
    badge: 'border-yellow-200 bg-yellow-100 text-yellow-800',
  },
  orange: {
    header: 'bg-orange-100 text-orange-800',
    dot: 'bg-orange-500',
    badge: 'border-orange-200 bg-orange-100 text-orange-800',
  },
  red: { header: 'bg-red-100 text-red-800', dot: 'bg-red-500', badge: 'border-red-200 bg-red-100 text-red-800' },
  purple: {
    header: 'bg-purple-100 text-purple-800',
    dot: 'bg-purple-500',
    badge: 'border-purple-200 bg-purple-100 text-purple-800',
  },
  pink: { header: 'bg-pink-100 text-pink-800', dot: 'bg-pink-500', badge: 'border-pink-200 bg-pink-100 text-pink-800' },
};

/** Classes de uma cor. Cor fora da paleta (dado antigo) usa o cinza. */
export function colorClasses(color: string): ColorClasses {
  return Object.hasOwn(COLOR_CLASSES, color) ? COLOR_CLASSES[color as Color] : COLOR_CLASSES.slate;
}
