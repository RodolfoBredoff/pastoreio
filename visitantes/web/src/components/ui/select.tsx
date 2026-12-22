// Seleção nativa (`<select>`) com a aparência dos campos. Usa o seletor do sistema, que funciona bem
// no celular e com leitores de tela. Opções entram como `<option>` nos filhos.
import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';
import { IconChevronDown } from '../icons';
import { FIELD_CLASS } from './input';

export type SelectProps = ComponentProps<'select'> & {
  /** Classes do contêiner (largura, margem). O padrão é ocupar toda a largura. */
  containerClassName?: string;
};

export function Select({ className, containerClassName, children, ...props }: SelectProps) {
  return (
    <div className={cn('relative w-full', containerClassName)}>
      <select className={cn(FIELD_CLASS, 'h-9 appearance-none truncate pl-3 pr-8', className)} {...props}>
        {children}
      </select>
      <IconChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 opacity-50" />
    </div>
  );
}
