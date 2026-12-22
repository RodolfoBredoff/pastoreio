// Resumo do fim da importação (Req. 12.12): criados, ignorados por motivo e total, com o link para o
// quadro do workflow. O foco vai para o título, para o leitor de tela começar pelo resultado.
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { BOARD_PARAMS } from '../board/board-query';
import { IconCheckCircle } from '../icons';
import { Button, buttonClass } from '../ui/button';
import { formatCount, plural, type ImportResultJson } from './import-types';

export function boardLink(workflowId: string): string {
  return `/?${new URLSearchParams({ [BOARD_PARAMS.workflow]: workflowId }).toString()}`;
}

export function ImportSummaryCard({
  result,
  workflowId,
  workflowName,
  onRestart,
}: {
  result: ImportResultJson;
  workflowId: string;
  workflowName: string;
  onRestart: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const items: [string, number][] = [
    ['Visitantes criados', result.created],
    ['Linhas inválidas ignoradas', result.skipped.invalid],
    ['Duplicados ignorados', result.skipped.duplicate],
    ['Linhas na planilha', result.total],
  ];

  return (
    <section aria-labelledby="resumo-importacao" className="mt-6 rounded-lg border p-6">
      <div className="flex items-start gap-3">
        <IconCheckCircle className="mt-1 size-5 shrink-0 text-primary" />
        <div className="min-w-0">
          <h2 id="resumo-importacao" ref={headingRef} tabIndex={-1} className="text-lg font-semibold outline-none">
            Importação concluída
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {`${plural(result.created, 'visitante criado', 'visitantes criados')} em ${workflowName}.`}
          </p>
        </div>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {items.map(([label, value]) => (
          <div key={label} className="rounded-lg border px-3 py-2">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-xl font-semibold tabular-nums">{formatCount(value)}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link to={boardLink(workflowId)} className={buttonClass()}>
          Abrir o quadro
        </Link>
        <Button variant="outline" onClick={onRestart}>
          Importar outra planilha
        </Button>
      </div>
    </section>
  );
}
