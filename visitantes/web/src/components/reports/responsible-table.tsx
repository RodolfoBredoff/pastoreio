// Tabela por Responsável (Req. 13.16, só para o Gestor): visitantes atribuídos e atrasados agora, e
// contatos e movimentações do Período feitos por cada usuário. A linha "Sem responsável" também
// recebe o que não tem autor, então cada coluna soma o total do relatório. A tabela rola dentro do
// próprio contêiner no celular, sem rolagem horizontal na página.
import type { ReportResponsibleRow } from '@visitantes/shared/reports/compute';
import { useId } from 'react';
import { formatCount } from './format';
import { responsibleRowName } from './report-model';

export function ResponsibleTable({ rows }: { rows: readonly ReportResponsibleRow[] }) {
  const titleId = useId();
  return (
    <div className="min-w-0 space-y-2">
      <h2 id={titleId} className="text-lg font-semibold">
        Por responsável
      </h2>
      <div
        role="region"
        aria-labelledby={titleId}
        // Focável para rolar com o teclado quando a tabela não cabe na tela.
        tabIndex={0}
        className="overflow-x-auto rounded-lg border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <table aria-labelledby={titleId} className="w-full min-w-[36rem] text-sm">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium">
                Responsável
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                Visitantes atribuídos
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                Contatos
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                Movimentações
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                Atrasados
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.userId ?? 'sem-responsavel'} className="border-t">
                <th scope="row" className="max-w-56 truncate px-4 py-2 text-left font-normal">
                  {responsibleRowName(row)}
                </th>
                <td className="px-4 py-2 text-right tabular-nums">{formatCount(row.assigned)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{formatCount(row.contacts)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{formatCount(row.movements)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{formatCount(row.overdue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
