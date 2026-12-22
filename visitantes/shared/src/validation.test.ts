import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  acceptInviteSchema,
  forgotPasswordSchema,
  hasNul,
  loginSchema,
  MESSAGES,
  noteCreateSchema,
  noteUpdateSchema,
  organizationCreateSchema,
  parseInput,
  passwordSchema,
  resetPasswordSchema,
  stageCreateSchema,
  stageUpdateSchema,
  tagCreateSchema,
  tagUpdateSchema,
  userCreateSchema,
  userUpdateSchema,
  visitorCreateSchema,
  visitorUpdateSchema,
  workflowCreateSchema,
} from './validation';

const TAG = '6F1C2B3A-0000-4000-8000-000000000001';

describe('parseInput', () => {
  it('recusa corpo que não é objeto com mensagem em português e sem campo', () => {
    expect(parseInput(visitorCreateSchema, null)).toEqual({ ok: false, message: MESSAGES.invalidBody, field: null });
    expect(parseInput(visitorCreateSchema, [])).toEqual({ ok: false, message: MESSAGES.invalidBody, field: null });
  });

  it('devolve a mensagem do primeiro campo inválido e o nome do campo', () => {
    expect(parseInput(visitorCreateSchema, {})).toEqual({
      ok: false,
      message: 'Informe o nome do visitante',
      field: 'full_name',
    });
    expect(parseInput(visitorCreateSchema, { full_name: 'Ana', phone: '123' })).toEqual({
      ok: false,
      message: 'Telefone deve ter de 10 a 13 dígitos',
      field: 'phone',
    });
    expect(parseInput(visitorCreateSchema, { full_name: 'Ana', email: 'ana@' })).toEqual({
      ok: false,
      message: 'E-mail inválido',
      field: 'email',
    });
  });
});

describe('visitorCreateSchema', () => {
  it('normaliza nome, telefone, campos vazios e tags', () => {
    const r = parseInput(visitorCreateSchema, {
      full_name: '  Ana   Souza ',
      phone: '(11) 98888-7777',
      email: '',
      address: '   ',
      origin: null,
      tag_ids: [TAG, TAG.toLowerCase()],
    });
    expect(r).toEqual({
      ok: true,
      data: {
        full_name: 'Ana Souza',
        phone: '11988887777',
        email: null,
        address: null,
        origin: null,
        tag_ids: [TAG.toLowerCase()],
      },
    });
  });

  it('deixa a data vazia para a API usar a data de São Paulo e recusa data inexistente', () => {
    const ok = parseInput(visitorCreateSchema, { full_name: 'Ana', first_visit_date: '' });
    expect(ok.ok && ok.data.first_visit_date).toBeUndefined();
    expect(parseInput(visitorCreateSchema, { full_name: 'Ana', first_visit_date: '2025-02-29' })).toMatchObject({
      ok: false,
      field: 'first_visit_date',
      message: MESSAGES.firstVisitDate,
    });
  });
});

describe('workflows, etapas e tags', () => {
  it('aplica os padrões do workflow e da etapa', () => {
    expect(parseInput(workflowCreateSchema, { name: ' Integração ' })).toEqual({
      ok: true,
      data: { name: 'Integração', useTemplate: false },
    });
    expect(parseInput(stageCreateSchema, { name: 'Contato feito' })).toEqual({
      ok: true,
      data: { name: 'Contato feito', color: 'slate', expected_days: null, kind: 'open' },
    });
  });

  it('recusa cor fora da paleta e edição vazia', () => {
    expect(parseInput(stageCreateSchema, { name: 'X', color: '#fff' })).toMatchObject({ ok: false, message: 'Cor inválida' });
    expect(parseInput(tagUpdateSchema, {})).toEqual({ ok: false, message: MESSAGES.noChanges, field: null });
  });
});

describe('organizationCreateSchema (CLI create-org)', () => {
  it('limpa os nomes e o e-mail e recusa nome longo demais ou e-mail inválido', () => {
    expect(
      parseInput(organizationCreateSchema, { name: ' Igreja   da Paz ', gestor_name: ' Ana  Souza', gestor_email: ' Ana@Paz.org ' }),
    ).toEqual({ ok: true, data: { name: 'Igreja da Paz', gestor_name: 'Ana Souza', gestor_email: 'Ana@Paz.org' } });
    const valid = { name: 'Igreja', gestor_name: 'Ana', gestor_email: 'ana@paz.org' };
    expect(parseInput(organizationCreateSchema, { ...valid, name: 'x'.repeat(121) })).toEqual({
      ok: false,
      message: 'Nome da organização deve ter no máximo 120 caracteres',
      field: 'name',
    });
    expect(parseInput(organizationCreateSchema, { ...valid, name: '   ' })).toMatchObject({ message: 'Informe o nome da organização' });
    expect(parseInput(organizationCreateSchema, { ...valid, gestor_email: 'ana@' })).toMatchObject({
      message: MESSAGES.email,
      field: 'gestor_email',
    });
  });
});

describe('anotações', () => {
  it('exige canal no contato e descarta o canal quando não é contato', () => {
    expect(parseInput(noteCreateSchema, { body: 'Liguei', is_contact: true })).toEqual({
      ok: false,
      message: MESSAGES.channelRequired,
      field: 'channel',
    });
    expect(parseInput(noteCreateSchema, { body: ' Oi ', channel: 'whatsapp' })).toEqual({
      ok: true,
      data: { body: 'Oi', is_contact: false, channel: null },
    });
  });

  it('na edição, canal sem a marcação de contato é recusado', () => {
    expect(parseInput(noteUpdateSchema, { channel: 'ligacao' })).toMatchObject({ ok: false, field: 'is_contact' });
    expect(parseInput(noteUpdateSchema, { body: 'Novo texto' })).toEqual({
      ok: true,
      data: { body: 'Novo texto', is_contact: undefined, channel: undefined },
    });
  });
});

describe('senhas', () => {
  it('conta caracteres, não unidades UTF-16', () => {
    // 4 emoji ocupam 8 unidades UTF-16, mas são só 4 caracteres.
    expect(parseInput(passwordSchema, '😀😀😀😀')).toMatchObject({ ok: false, message: MESSAGES.passwordTooShort });
  });

  it('o login não aplica o mínimo, para a senha errada cair na mensagem genérica', () => {
    expect(parseInput(loginSchema, { email: ' ana@igreja.org ', password: '123' })).toEqual({
      ok: true,
      data: { email: 'ana@igreja.org', password: '123' },
    });
  });
});

describe('U+0000 (NUL) nos campos de texto', () => {
  const LINK_TOKEN = 'A'.repeat(43);
  const visitor = {
    full_name: 'Ana Souza',
    phone: '11988887777',
    email: 'ana@igreja.org',
    address: 'Rua das Flores, 10',
    origin: 'Culto de domingo',
    notes: 'Veio com a família',
  };
  const user = { name: 'Ana Souza', email: 'ana@igreja.org', role: 'gestor', phone: '11988887777' };
  const organization = { name: 'Igreja da Paz', gestor_name: 'Ana Souza', gestor_email: 'ana@igreja.org' };

  // [esquema, corpo válido, campo, nome do campo na mensagem]
  const cases: [string, z.ZodType, Record<string, unknown>, string, string][] = [
    ['workflow', workflowCreateSchema, { name: 'Integração' }, 'name', 'Nome do workflow'],
    ['etapa', stageCreateSchema, { name: 'Contato feito' }, 'name', 'Nome da etapa'],
    ['etapa (edição)', stageUpdateSchema, { name: 'Contato feito' }, 'name', 'Nome da etapa'],
    ['tag', tagCreateSchema, { name: 'Jovens', color: 'blue' }, 'name', 'Nome da tag'],
    ['tag (edição)', tagUpdateSchema, { name: 'Jovens' }, 'name', 'Nome da tag'],
    ['visitante: nome', visitorCreateSchema, visitor, 'full_name', 'Nome'],
    ['visitante: telefone', visitorCreateSchema, visitor, 'phone', 'Telefone'],
    ['visitante: e-mail', visitorCreateSchema, visitor, 'email', 'E-mail'],
    ['visitante: endereço', visitorCreateSchema, visitor, 'address', 'Endereço'],
    ['visitante: origem', visitorCreateSchema, visitor, 'origin', 'Origem'],
    ['visitante: observações', visitorCreateSchema, visitor, 'notes', 'Observações'],
    ['visitante (edição): observações', visitorUpdateSchema, { notes: 'Veio sozinho' }, 'notes', 'Observações'],
    ['anotação', noteCreateSchema, { body: 'Liguei e conversamos' }, 'body', 'Anotação'],
    ['anotação (edição)', noteUpdateSchema, { body: 'Liguei e conversamos' }, 'body', 'Anotação'],
    ['usuário: nome', userCreateSchema, user, 'name', 'Nome'],
    ['usuário: e-mail', userCreateSchema, user, 'email', 'E-mail'],
    ['usuário: telefone', userCreateSchema, user, 'phone', 'Telefone'],
    ['usuário (edição): nome', userUpdateSchema, { name: 'Ana Souza' }, 'name', 'Nome'],
    ['organização: nome', organizationCreateSchema, organization, 'name', 'Nome da organização'],
    ['organização: nome do Gestor', organizationCreateSchema, organization, 'gestor_name', 'Nome'],
    ['organização: e-mail do Gestor', organizationCreateSchema, organization, 'gestor_email', 'E-mail'],
    ['convite: senha', acceptInviteSchema, { token: LINK_TOKEN, password: 'senha-secreta' }, 'password', 'Senha'],
    ['redefinição: senha', resetPasswordSchema, { token: LINK_TOKEN, password: 'senha-secreta' }, 'password', 'Senha'],
  ];

  it.each(cases)('%s: recusa com "<campo> contém um caractere inválido"', (_label, schema, body, field, name) => {
    expect(parseInput(schema, body).ok).toBe(true);
    const value = String(body[field]);
    const refused = { ok: false, message: `${name} contém um caractere inválido`, field };
    for (const withNul of [`${value}\u0000`, `\u0000${value}`, `${value.slice(0, 2)}\u0000${value.slice(2)}`])
      expect(parseInput(schema, { ...body, [field]: withNul }), JSON.stringify(withNul)).toEqual(refused);
  });

  it('o NUL vem antes das outras regras do campo', () => {
    expect(parseInput(noteCreateSchema, { body: `${'a'.repeat(2001)}\u0000` })).toMatchObject({
      message: 'Anotação contém um caractere inválido',
    });
    // Sem o NUL, o telefone com máscara seria aceito: normalizePhone guarda só os dígitos
    expect(parseInput(visitorCreateSchema, { full_name: 'Ana', phone: '(11) 98888-7777\u0000' })).toMatchObject({
      message: 'Telefone contém um caractere inválido',
    });
    expect(parseInput(passwordSchema, '\u0000'.repeat(8))).toMatchObject({ ok: false, message: 'Senha contém um caractere inválido' });
  });

  it('o token do link com NUL recebe a mensagem do link', () => {
    expect(parseInput(acceptInviteSchema, { token: `${LINK_TOKEN}\u0000`, password: 'senha-secreta' })).toEqual({
      ok: false,
      message: MESSAGES.invalidLink,
      field: 'token',
    });
  });

  it('o login e a recuperação aceitam NUL (a rota responde como a e-mail ou senha errados)', () => {
    expect(parseInput(loginSchema, { email: 'a\u0000b@x.org', password: '\u0000'.repeat(7) })).toEqual({
      ok: true,
      data: { email: 'a\u0000b@x.org', password: '\u0000'.repeat(7) },
    });
    expect(parseInput(forgotPasswordSchema, { email: '\u0000' })).toEqual({ ok: true, data: { email: '\u0000' } });
  });

  it('os outros caracteres de controle continuam aceitos', () => {
    const body = 'Primeira linha\r\nSegunda\tcom tabulação\u000bquebra do Word\u0001fim';
    expect(parseInput(noteCreateSchema, { body })).toMatchObject({ ok: true, data: { body } });
    expect(parseInput(visitorCreateSchema, { full_name: 'Ana', address: 'Rua A, 10\nApto 2' })).toMatchObject({
      ok: true,
      data: { address: 'Rua A, 10\nApto 2' },
    });
    expect(parseInput(passwordSchema, 'senha\tcom\u0001controle')).toEqual({ ok: true, data: 'senha\tcom\u0001controle' });
    // Nos nomes, `collapseSpaces` troca o caractere de controle por espaço
    expect(parseInput(tagCreateSchema, { name: 'Jo\u0001vens', color: 'blue' })).toMatchObject({ ok: true, data: { name: 'Jo vens' } });
  });

  it('hasNul', () => {
    expect(['', 'abc', 'a\u0001b', '\u2400'].map(hasNul)).toEqual([false, false, false, false]);
    expect(['\u0000', 'a\u0000', '\u0000b'].map(hasNul)).toEqual([true, true, true]);
  });
});
