// Prévia da importação (Req. 12.6–12.8): contagens, filtro por situação e as linhas em páginas de 50.
//
// - Uma planilha pode ter 2.000 linhas; a tela mostra só a página atual, então nunca há mais de 50
//   linhas no DOM, e o filtro roda sobre a lista já classificada pela API.
// - A partir de 640 px é uma tabela; abaixo, a mesma página vira cartões.
// - "Linha" é o número da linha na planilha (`lines`, de read-spreadsheet.ts): o cabeçalho é a linha 1,
//   então sem linhas vazias no meio a primeira linha de dados é a 2 (`index + 2`).
import type { ClassifiedRow, RowStatus } from '@visitantes/shared/import/types';
import { useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';
import { SelectField } from '../users/form-parts';
import { formatCount, STATUS_BADGE_CLASSES, STATUS_LABELS, type PreviewJson } from './import-types';

export const PREVIEW_PAGE_SIZE = 50;

type Filter = 'all' | RowStatus;

const FILTER_LABELS: Record<Filter, string> = {
  all: 'Todas',
  valid: 'Válidas',
  invalid: 'Inválidas',
  duplicate: 'Duplicadas',
};

export function StatusBadge({ status }: { status: RowStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-semibold',
        STATUS_BADGE_CLASSES[status],
      )}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}

function Empty() {
  return <span className="text-muted-foreground">—</span>;
}

export function PreviewCountsList({ counts }: { counts: PreviewJson['counts'] }) {
  const items: [string, number, string][] = [
    ['Linhas', counts.total, ''],
    ['Válidas', counts.valid, 'text-green-700'],
    ['Inválidas', counts.invalid, 'text-red-700'],
    ['Duplicadas', counts.duplicate, 'text-amber-800'],
  ];
  return (
    <dl aria-label="Resumo da prévia" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {items.map(([label, value, tone]) => (
        <div key={label} className="rounded-lg border px-3 py-2">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className={cn('text-xl font-semibold tabular-nums', tone)}>{formatCount(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PreviewTable({ preview, lines }: { preview: PreviewJson; lines: readonly number[] }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(0);

  const filtered = useMemo(
    () => (filter === 'all' ? preview.rows : preview.rows.filter((row) => row.status === filter)),
    [preview.rows, filter],
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / PREVIEW_PAGE_SIZE));
  const current = Math.min(page, pageCount - 1);
  const start = current * PREVIEW_PAGE_SIZE;
  const visible = filtered.slice(start, start + PREVIEW_PAGE_SIZE);
  const lineOf = (row: ClassifiedRow) => lines[row.index] ?? row.index + 2;
  const countOf = (f: Filter) => (f === 'all' ? preview.counts.total : preview.counts[f]);

  return (
    <div className="space-y-3">
      <PreviewCountsList counts={preview.counts} />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <SelectField
          label="Mostrar"
          className="w-full sm:w-56"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value as Filter);
            setPage(0);
          }}
        >
          {(Object.keys(FILTER_LABELS) as Filter[]).map((f) => (
            <option key={f} value={f}>
              {`${FILTER_LABELS[f]} (${formatCount(countOf(f))})`}
            </option>
          ))}
        </SelectField>
        <Pagination
          start={start}
          shown={visible.length}
          total={filtered.length}
          page={current}
          pageCount={pageCount}
          onPage={setPage}
        />
      </div>

      {visible.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          Nenhuma linha com esta situação.
        </p>
      ) : (
        <>
          {/* `relative`: o `<caption>` `sr-only` (position: absolute) fica dentro do recorte do contêiner. */}
          <div className="relative hidden overflow-x-auto rounded-lg border sm:block">
            <table className="w-full text-sm">
              <caption className="sr-only">Linhas da planilha com a situação de cada uma</caption>
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Linha</th>
                  <th scope="col" className="px-3 py-2 font-medium">Nome</th>
                  <th scope="col" className="px-3 py-2 font-medium">Telefone</th>
                  <th scope="col" className="px-3 py-2 font-medium">Endereço</th>
                  <th scope="col" className="px-3 py-2 font-medium">Situação</th>
                  <th scope="col" className="px-3 py-2 font-medium">Motivo</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {visible.map((row) => (
                  <tr key={row.index} className="align-top">
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">{lineOf(row)}</td>
                    <td className="px-3 py-2 break-words">{row.name || <Empty />}</td>
                    <td className="px-3 py-2 tabular-nums">{row.phone || <Empty />}</td>
                    <td className="px-3 py-2 break-words">{row.address ?? <Empty />}</td>
                    <td className="px-3 py-2">
                      <StatusBadge status={row.status} />
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{row.reason ?? <Empty />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul aria-label="Linhas da prévia" className="space-y-2 sm:hidden">
            {visible.map((row) => (
              <li key={row.index} className="rounded-lg border p-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 break-words font-medium">{row.name || <Empty />}</p>
                  <StatusBadge status={row.status} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {`Linha ${lineOf(row)}`}
                  {row.phone ? ` · ${row.phone}` : ''}
                </p>
                {row.address ? <p className="mt-1 break-words text-xs">{row.address}</p> : null}
                {row.reason ? <p className="mt-1 text-xs text-muted-foreground">{row.reason}</p> : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Pagination({
  start,
  shown,
  total,
  page,
  pageCount,
  onPage,
}: {
  start: number;
  shown: number;
  total: number;
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
}) {
  if (total === 0) return null;
  return (
    <nav aria-label="Páginas da prévia" className="flex items-center gap-2 text-sm">
      <span className="tabular-nums text-muted-foreground">
        {`${formatCount(start + 1)}–${formatCount(start + shown)} de ${formatCount(total)}`}
      </span>
      {pageCount > 1 ? (
        <>
          <Button variant="outline" size="sm" disabled={page === 0} onClick={() => onPage(page - 1)}>
            Anterior
          </Button>
          <Button variant="outline" size="sm" disabled={page >= pageCount - 1} onClick={() => onPage(page + 1)}>
            Próxima
          </Button>
        </>
      ) : null}
    </nav>
  );
}
