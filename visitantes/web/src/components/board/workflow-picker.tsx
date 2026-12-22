// Seletor do workflow aberto no quadro. Os arquivados ficam num grupo à parte e abrem só para
// consulta (Req. 5.12: os dados continuam, mas o workflow não recebe visitantes novos).
import { Select } from '../ui/select';
import { isArchived } from './board-model';
import type { WorkflowJson } from './types';

export function WorkflowPicker({
  workflows,
  value,
  onChange,
}: {
  workflows: readonly WorkflowJson[];
  value: string;
  onChange: (workflowId: string) => void;
}) {
  const active = workflows.filter((w) => !isArchived(w));
  const archived = workflows.filter(isArchived);
  return (
    <Select aria-label="Workflow" containerClassName="w-full sm:w-72" value={value} onChange={(e) => onChange(e.target.value)}>
      {active.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
        </option>
      ))}
      {archived.length === 0 ? null : (
        <optgroup label="Arquivados">
          {archived.map((w) => (
            <option key={w.id} value={w.id}>
              {`${w.name} (arquivado)`}
            </option>
          ))}
        </optgroup>
      )}
    </Select>
  );
}
