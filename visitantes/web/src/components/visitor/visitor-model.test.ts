// Regras puras do diálogo do visitante (Req. 9.4, 9.6, 9.7, 9.10, 11.3, 11.5–11.7, 12.13).
import { parseInput, visitorUpdateSchema } from '@visitantes/shared/validation';
import { describe, expect, it } from 'vitest';
import {
  ACOLHEDOR_ID,
  GESTOR_ID,
  makeEvent,
  makeNote,
  makeVisitor,
  ORG_ID,
  PAULA_ID,
  TAG_CASAL,
  TAG_JOVEM,
  uuid,
} from './test-fixtures';
import {
  canEditNote,
  describeEvent,
  editedLabel,
  formatCalendarDate,
  formatDateTime,
  formValuesOf,
  historyOf,
  toEvent,
  visitorPatch,
  visitorPermissions,
} from './visitor-model';

const gestor = { userId: GESTOR_ID, orgId: ORG_ID, role: 'gestor' as const };
const acolhedor = { userId: ACOLHEDOR_ID, orgId: ORG_ID, role: 'acolhedor' as const };
const VISITOR_ID = uuid(500);
const describeJson = (event: Parameters<typeof makeEvent>[0]) => describeEvent(toEvent(makeEvent(event), VISITOR_ID));

describe('visitorPermissions', () => {
  it('Gestor pode tudo; Acolhedor Responsável que não cadastrou só move e anota', () => {
    const visitor = makeVisitor({ responsible_id: ACOLHEDOR_ID, created_by: GESTOR_ID });
    expect(visitorPermissions(gestor, visitor)).toEqual({
      edit: true,
      changeResponsible: true,
      move: true,
      annotate: true,
      delete: true,
    });
    expect(visitorPermissions(acolhedor, visitor)).toEqual({
      edit: false,
      changeResponsible: false,
      move: true,
      annotate: true,
      delete: false,
    });
  });

  it('Acolhedor que cadastrou e é o Responsável edita, mas não troca o Responsável nem exclui', () => {
    const visitor = makeVisitor({ responsible_id: ACOLHEDOR_ID, created_by: ACOLHEDOR_ID });
    expect(visitorPermissions(acolhedor, visitor)).toEqual({
      edit: true,
      changeResponsible: false,
      move: true,
      annotate: true,
      delete: false,
    });
  });

  it('só o autor edita a nota, Gestor incluído; autor removido ninguém edita', () => {
    expect(canEditNote(acolhedor, { authorId: ACOLHEDOR_ID })).toBe(true);
    expect(canEditNote(gestor, { authorId: ACOLHEDOR_ID })).toBe(false);
    expect(canEditNote(gestor, { authorId: null })).toBe(false);
  });
});

describe('textos do histórico', () => {
  it('descreve cada tipo de evento, com a origem quando não foi manual', () => {
    expect(describeJson({ id: '1', type: 'created', to_stage_name: 'Primeira visita', created_at: '' })).toBe(
      'Cadastrado na etapa “Primeira visita”',
    );
    expect(
      describeJson({ id: '2', type: 'created', origin: 'importacao', to_stage_name: 'Primeira visita', created_at: '' }),
    ).toBe('Cadastrado na etapa “Primeira visita” (importação de planilha)');
    expect(describeJson({ id: '3', type: 'created', origin: 'migracao', created_at: '' })).toBe(
      'Cadastrado (migração da versão anterior)',
    );
    expect(
      describeJson({
        id: '4',
        type: 'moved',
        from_stage_name: 'Primeira visita',
        to_stage_name: 'Contato feito',
        movement_status: 'avancou',
        created_at: '',
      }),
    ).toBe('Movido de “Primeira visita” para “Contato feito” · avançou');
    expect(
      describeJson({ id: '5', type: 'moved', from_stage_name: 'Contato feito', to_stage_name: 'Desistiu', movement_status: 'encerrou', created_at: '' }),
    ).toBe('Movido de “Contato feito” para “Desistiu” · encerrou');
    expect(describeJson({ id: '6', type: 'edited', created_at: '' })).toBe('Cadastro editado');
    expect(describeJson({ id: '7', type: 'note_edited', created_at: '' })).toBe('Anotação editada');
  });

  it('troca de Responsável mostra o anterior e o novo, inclusive vazio', () => {
    const change = (from: string | null, to: string | null) =>
      describeJson({ id: 'r', type: 'responsible_changed', from_responsible_name: from, to_responsible_name: to, created_at: '' });
    expect(change('João', 'Paula')).toBe('Responsável alterado de João para Paula');
    expect(change(null, 'Paula')).toBe('Responsável definido: Paula');
    expect(change('João', null)).toBe('Responsável removido (era João)');
  });

  it('datas no horário de São Paulo e "editada · data"', () => {
    // 02:30 UTC de 01/03 ainda é 28/02 em São Paulo (UTC-3).
    expect(formatDateTime(new Date('2026-03-01T02:30:00.000Z'))).toBe('28/02/2026 23:30');
    expect(editedLabel(new Date('2026-02-22T15:30:00.000Z'))).toBe('editada · 22/02/2026 12:30');
    expect(formatCalendarDate('2026-02-20')).toBe('20/02/2026');
  });
});

describe('historyOf', () => {
  it('junta notas e eventos do mais novo para o mais antigo; a nota editada fica na data de criação', () => {
    const items = historyOf({
      visitor: makeVisitor(),
      notes: [
        makeNote({ id: 'n-new', body: 'b', created_at: '2026-02-24T11:00:00.000Z' }),
        makeNote({ id: 'n-old', body: 'a', created_at: '2026-02-21T12:00:00.000Z', edited_at: '2026-02-25T10:00:00.000Z' }),
      ],
      events: [
        makeEvent({ id: 'e-moved', type: 'moved', created_at: '2026-02-23T18:00:00.000Z' }),
        makeEvent({ id: 'e-created', type: 'created', created_at: '2026-02-20T13:00:00.000Z' }),
      ],
    });
    expect(items.map((i) => i.id)).toEqual(['n-new', 'e-moved', 'n-old', 'e-created']);
    const note = items[2];
    expect(note?.kind === 'note' && note.note.editedAt?.toISOString()).toBe('2026-02-25T10:00:00.000Z');
  });
});

describe('visitorPatch', () => {
  const visitor = makeVisitor({ tags: [TAG_JOVEM], responsible_id: ACOLHEDOR_ID });
  const patchOf = (change: Partial<ReturnType<typeof formValuesOf>>, canChangeResponsible = true) => {
    const initial = formValuesOf(visitor);
    const current = { ...initial, ...change };
    const parsed = parseInput(visitorUpdateSchema, {
      ...current,
      responsible_id: current.responsible_id === '' ? null : current.responsible_id,
    });
    if (!parsed.ok) throw new Error(parsed.message);
    return visitorPatch(initial, current, parsed.data, canChangeResponsible);
  };

  it('manda só o que mudou, no formato do esquema', () => {
    expect(patchOf({})).toEqual({});
    expect(patchOf({ email: '  ' })).toEqual({ email: null });
    expect(patchOf({ phone: '(21) 3333-4444', full_name: 'Ana  Souza Lima' })).toEqual({
      phone: '2133334444',
      full_name: 'Ana Souza Lima',
    });
    expect(patchOf({ tag_ids: [TAG_CASAL.id, TAG_JOVEM.id] })).toEqual({ tag_ids: [TAG_CASAL.id, TAG_JOVEM.id] });
  });

  it('tags na mesma seleção em outra ordem não contam como mudança', () => {
    const twoTags = makeVisitor({ tags: [TAG_JOVEM, TAG_CASAL] });
    const initial = formValuesOf(twoTags);
    const current = { ...initial, tag_ids: [TAG_CASAL.id, TAG_JOVEM.id] };
    const parsed = parseInput(visitorUpdateSchema, { tag_ids: current.tag_ids });
    if (!parsed.ok) throw new Error(parsed.message);
    expect(visitorPatch(initial, current, parsed.data, false)).toEqual({});
  });

  it('Responsável só entra para quem pode trocar', () => {
    expect(patchOf({ responsible_id: PAULA_ID })).toEqual({ responsible_id: PAULA_ID });
    expect(patchOf({ responsible_id: '' })).toEqual({ responsible_id: null });
    expect(patchOf({ responsible_id: PAULA_ID }, false)).toEqual({});
  });
});
