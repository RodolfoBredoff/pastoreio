// Cores dos gráficos (SVG do recharts), na mesma paleta das etapas e tags (`COLORS` do shared).
//
// O recharts recebe as cores como texto (atributos `fill`/`stroke`), então ficam aqui em hexadecimal,
// nos tons 600/700 do Tailwind. Todos têm contraste de pelo menos 3:1 com o fundo branco (WCAG 1.4.11,
// objetos gráficos); o rótulo com o valor fica fora da barra, no texto escuro, e a cor nunca é a
// única pista: cada barra tem o nome no eixo e os dados também estão na tabela para leitor de tela.
import type { MovementStatus } from '@visitantes/shared/types';
import type { Color } from '@visitantes/shared/validation';

export const CHART_COLORS: Record<Color, string> = {
  slate: '#475569', // slate-600, 7,6:1
  blue: '#2563eb', // blue-600, 5,2:1
  green: '#15803d', // green-700, 5,0:1
  yellow: '#a16207', // yellow-700, 4,9:1
  orange: '#c2410c', // orange-700, 5,2:1
  red: '#dc2626', // red-600, 4,8:1
  purple: '#9333ea', // purple-600, 5,4:1
  pink: '#db2777', // pink-600, 4,6:1
};

/** Verde primário do portal (`--color-primary`, hsl(145 55% 30%)), 5,5:1. */
export const PRIMARY_CHART_COLOR = '#227745';

/** Texto dos eixos e rótulos (gray-600, 7,6:1). */
export const AXIS_TEXT_COLOR = '#4b5563';

/** Linhas de grade, só decorativas. */
export const GRID_COLOR = '#e5e7eb';

export const STATUS_COLORS: Record<MovementStatus, string> = {
  avancou: CHART_COLORS.green,
  retrocedeu: CHART_COLORS.orange,
  concluiu: CHART_COLORS.blue,
  encerrou: CHART_COLORS.red,
};

/** Cor de uma etapa ou tag. Cor fora da paleta (dado antigo) usa o cinza. */
export function chartColor(color: string | undefined): string {
  return color !== undefined && Object.hasOwn(CHART_COLORS, color) ? CHART_COLORS[color as Color] : CHART_COLORS.slate;
}
