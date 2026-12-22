import { describe, expect, it } from 'vitest';
import { LIMITS } from '../validation';
import { classifyRows, IMPORT_REASONS } from './classify';

const none = new Set<string>();

describe('classifyRows', () => {
  it('limpa nome e endereço e guarda o telefone só com dígitos', () => {
    expect(classifyRows([{ name: '  Ana   Maria ', phone: '(11) 98888-7777', address: ' Rua A,\n10 ' }], none)).toEqual([
      { index: 0, name: 'Ana Maria', phone: '11988887777', address: 'Rua A, 10', status: 'valid', reason: null },
    ]);
  });

  it('trata endereço vazio ou ausente como null', () => {
    const rows = classifyRows(
      [
        { name: 'Ana', phone: '1133334444', address: '   ' },
        { name: 'Bia', phone: '1133335555' },
        { name: 'Caio', phone: '1133336666', address: null },
      ],
      none,
    );
    expect(rows.map((r) => r.address)).toEqual([null, null, null]);
  });

  it('aceita de 10 a 13 dígitos e recusa 9 e 14', () => {
    const rows = classifyRows(
      ['113333444', '1133334444', '5511988887777', '55119888877771'].map((phone) => ({ name: 'Ana', phone })),
      none,
    );
    expect(rows.map((r) => r.status)).toEqual(['invalid', 'valid', 'valid', 'invalid']);
    expect(rows[0]?.reason).toBe(IMPORT_REASONS.invalidPhone);
  });

  it('marca como inválida a linha sem nome ou sem telefone, citando os motivos', () => {
    const rows = classifyRows(
      [
        { name: '   ', phone: '11988887777' },
        { name: 'Ana', phone: '' },
        { name: '', phone: 'sem número' },
      ],
      none,
    );
    expect(rows.map((r) => [r.status, r.reason])).toEqual([
      ['invalid', IMPORT_REASONS.emptyName],
      ['invalid', IMPORT_REASONS.emptyPhone],
      ['invalid', `${IMPORT_REASONS.emptyName}; ${IMPORT_REASONS.emptyPhone}`],
    ]);
  });

  it('marca como duplicado o telefone que já existe no workflow', () => {
    const [row] = classifyRows([{ name: 'Ana', phone: '+55 11 98888-7777' }], new Set(['5511988887777']));
    expect(row).toMatchObject({ status: 'duplicate', reason: IMPORT_REASONS.existingPhone });
  });

  it('marca como duplicado o telefone repetido de uma linha anterior, com máscara diferente', () => {
    const rows = classifyRows(
      [
        { name: 'Ana', phone: '(11) 98888-7777' },
        { name: 'Ana Maria', phone: '11 988887777' },
      ],
      none,
    );
    expect(rows.map((r) => [r.status, r.reason])).toEqual([
      ['valid', null],
      ['duplicate', IMPORT_REASONS.repeatedPhone],
    ]);
  });

  it('dá preferência ao motivo do workflow quando as duas situações valem', () => {
    const rows = classifyRows(
      [
        { name: 'Ana', phone: '11988887777' },
        { name: 'Bia', phone: '11988887777' },
      ],
      new Set(['11988887777']),
    );
    expect(rows.map((r) => r.reason)).toEqual([IMPORT_REASONS.existingPhone, IMPORT_REASONS.existingPhone]);
  });

  it('não conta o telefone de uma linha inválida, nem marca a inválida como duplicada', () => {
    const rows = classifyRows(
      [
        { name: '', phone: '11988887777' },
        { name: 'Ana', phone: '11988887777' },
        { name: '', phone: '1133334444' },
      ],
      new Set(['1133334444']),
    );
    expect(rows.map((r) => r.status)).toEqual(['invalid', 'valid', 'invalid']);
  });

  it('corta nome e endereço longos sem invalidar a linha', () => {
    const [row] = classifyRows([{ name: 'a'.repeat(300), phone: '11988887777', address: 'r'.repeat(400) }], none);
    expect(row?.status).toBe('valid');
    expect(row?.name).toHaveLength(LIMITS.visitorName);
    expect(row?.address).toHaveLength(LIMITS.address);
  });

  it('devolve uma linha classificada por linha recebida, na mesma ordem', () => {
    const input = [
      { name: 'Ana', phone: '11988887777' },
      { name: '', phone: '' },
      { name: 'Bia', phone: '11988887777' },
    ];
    expect(classifyRows(input, none).map((r) => r.index)).toEqual([0, 1, 2]);
    expect(classifyRows([], none)).toEqual([]);
  });
});
