// Escolha da cor da paleta `COLORS` em botões de opção nativos (`type="radio"`): as setas trocam a
// cor, e o leitor de tela lê o nome dela ("Azul"). A cor escolhida também tem marca de seleção e o
// nome escrito ao lado do rótulo, para não depender só da cor.
import { useId, type RefObject } from 'react';
import { COLORS, type Color } from '@visitantes/shared/validation';
import { cn } from '../../lib/cn';
import { COLOR_CLASSES, COLOR_LABELS } from './tag-colors';

export type ColorPickerProps = {
  label: string;
  value: Color;
  onChange: (color: Color) => void;
  error?: string | null | undefined;
  /** Vai para a opção marcada, para o formulário focar o campo com erro. */
  inputRef?: RefObject<HTMLInputElement | null>;
};

export function ColorPicker({ label, value, onChange, error, inputRef }: ColorPickerProps) {
  const id = useId();
  const errorId = `${id}-erro`;
  return (
    <fieldset aria-describedby={error ? errorId : undefined} className="space-y-2">
      <legend className="text-sm font-medium leading-none">{label}</legend>
      <p aria-hidden="true" className="text-xs text-muted-foreground">
        {COLOR_LABELS[value]}
      </p>
      <div className="flex flex-wrap gap-2">
        {COLORS.map((color) => (
          <label key={color} title={COLOR_LABELS[color]} className="cursor-pointer">
            <input
              ref={color === value ? inputRef : undefined}
              type="radio"
              name={id}
              value={color}
              checked={color === value}
              onChange={() => onChange(color)}
              aria-invalid={error ? true : undefined}
              className="peer sr-only"
            />
            <span
              aria-hidden="true"
              className={cn(
                'flex size-9 items-center justify-center rounded-full text-white ring-offset-2 ring-offset-background transition-shadow',
                'peer-checked:ring-2 peer-checked:ring-foreground',
                'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-ring',
                COLOR_CLASSES[color].swatch,
              )}
            >
              {color === value ? <CheckMark /> : null}
            </span>
            <span className="sr-only">{COLOR_LABELS[color]}</span>
          </label>
        ))}
      </div>
      {error ? (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function CheckMark() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" className="size-4" focusable="false">
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}
