// Limites e esquemas das rotas de importação (Req. 12.5, 16.2).
import { describe, expect, it } from 'vitest';
import { importPreviewSchema, importRunSchema, parseInput } from '../validation';
import {
  IMPORT_LIMIT_MESSAGE,
  IMPORT_LIMITS,
  IMPORT_TAGS_LIMIT_MESSAGE,
  jsonByteLength,
  utf8ByteLength,
} from './limits';

const WF = '11111111-1111-4111-8111-111111111111';
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Pessoa ${i}`, phone: '11988887777' }));
const tagIds = (n: number) => Array.from({ length: n }, (_, i) => `22222222-2222-4222-8222-${String(i).padStart(12, '0')}`);

describe('IMPORT_LIMITS', () => {
  it('são 2.000 linhas, 5 MB e 5 tags, como nas mensagens', () => {
    expect(IMPORT_LIMITS).toEqual({ maxRows: 2000, maxBytes: 5 * 1024 * 1024, maxTags: 5 });
    expect(IMPORT_LIMIT_MESSAGE).toBe('Limite: 5 MB e 2.000 linhas');
    expect(IMPORT_TAGS_LIMIT_MESSAGE).toBe('Escolha no máximo 5 tags por importação');
  });
});

describe('utf8ByteLength e jsonByteLength', () => {
  it('contam os bytes em UTF-8', () => {
    expect(utf8ByteLength('')).toBe(0);
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('ção')).toBe(5);
    expect(utf8ByteLength('€')).toBe(3);
    expect(utf8ByteLength('😀')).toBe(4);
    expect(utf8ByteLength('\ud800')).toBe(3);
    expect(jsonByteLength({ a: 'é' })).toBe(10); // {"a":"é"}: 8 bytes ASCII e 2 do é
    expect(jsonByteLength(undefined)).toBe(0);
  });
});

describe('importPreviewSchema e importRunSchema', () => {
  it('aceitam de 1 a 2.000 linhas e recusam 0 e 2.001 com a mensagem do limite', () => {
    expect(parseInput(importPreviewSchema, { workflow_id: WF, rows: rows(2000) }).ok).toBe(true);
    expect(parseInput(importPreviewSchema, { workflow_id: WF, rows: rows(2001) })).toEqual({
      ok: false,
      message: IMPORT_LIMIT_MESSAGE,
      field: 'rows',
    });
    expect(parseInput(importRunSchema, { workflow_id: WF, rows: rows(2001) })).toMatchObject({ message: IMPORT_LIMIT_MESSAGE });
    expect(parseInput(importPreviewSchema, { workflow_id: WF, rows: [] })).toMatchObject({
      ok: false,
      message: 'A planilha não tem linhas de dados',
    });
  });

  it('preenchem os padrões da confirmação e tiram tags repetidas', () => {
    const tag = '22222222-2222-4222-8222-222222222222';
    expect(parseInput(importRunSchema, { workflow_id: WF, rows: rows(1), tag_ids: [tag, tag.toUpperCase()] })).toEqual({
      ok: true,
      data: { workflow_id: WF, tag_ids: [tag], include_duplicates: false, rows: rows(1) },
    });
  });

  it('a confirmação aceita até 5 tags e recusa 6 com a mensagem e o campo tag_ids', () => {
    expect(parseInput(importRunSchema, { workflow_id: WF, rows: rows(1), tag_ids: tagIds(5) })).toMatchObject({
      ok: true,
      data: { tag_ids: tagIds(5) },
    });
    expect(parseInput(importRunSchema, { workflow_id: WF, rows: rows(1), tag_ids: tagIds(6) })).toEqual({
      ok: false,
      message: IMPORT_TAGS_LIMIT_MESSAGE,
      field: 'tag_ids',
    });
  });

  it('recusam célula que não é texto e workflow ausente, citando o campo', () => {
    expect(parseInput(importPreviewSchema, { workflow_id: WF, rows: [{ name: 'Ana', phone: 11988887777 }] })).toEqual({
      ok: false,
      message: 'Telefone da linha deve ser um texto',
      field: 'rows.0.phone',
    });
    expect(parseInput(importPreviewSchema, { rows: rows(1) })).toEqual({
      ok: false,
      message: 'Escolha o workflow de destino',
      field: 'workflow_id',
    });
  });
});
