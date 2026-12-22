// Esquemas `zod` das entradas da API_Visitantes (Req. 16.2). O portal usa os
// mesmos esquemas nos formulários. Toda mensagem é em português e cita o campo.
// Os limites seguem o tamanho das colunas no banco (design.md, Data Models).
//
// Convenções dos campos opcionais de texto:
// - ausente (undefined): não informado; no PATCH, mantém o valor atual;
// - null ou '' (depois do trim): limpa o campo e vira null.
//
// U+0000 (NUL): todo campo de texto livre passa por `text()`, que recusa o NUL antes de qualquer
// outra regra, com a mensagem "<Campo> contém um caractere inválido". Dois motivos:
// - o Postgres não guarda NUL em `text`, `varchar` nem `jsonb`; o valor chegaria ao banco e daria
//   erro 22021 (um 500, contra a Property 29);
// - o HMAC-SHA256 dentro do scrypt completa a senha com zeros até 64 bytes, então "abc" e "abc\0"
//   dariam a mesma chave. Sem NUL em senha nenhuma, isso não acontece (ver api/src/auth/password.ts).
// Os outros caracteres de controle continuam aceitos. O banco guarda todos, o portal os mostra
// escapados, e alguns vêm de texto legítimo: tabulação e quebras de linha (\t, \n, \r) em anotações,
// endereços e observações, e a tabulação vertical (U+000B) que o Word usa na quebra de linha manual
// e que aparece quando se cola texto dele. Recusá-los daria um erro que a pessoa não consegue
// corrigir, porque o caractere não aparece na tela. Nos nomes, `collapseSpaces` já troca qualquer
// caractere de controle por espaço. Quem um dia exportar para XML ou XLSX (que não aceitam a maioria
// dos C0) escapa na saída.
// Ficam de fora o e-mail e a senha do login e o e-mail da recuperação (`loginEmail` e `loginSchema`):
// lá um NUL não pode virar 422, ou uma tentativa com NUL ficaria diferente de uma senha errada
// (Req. 3.2). As rotas tratam o NUL como falha genérica (api/src/routes/auth.ts e auth-tokens.ts).
// Ids (`z.guid`), datas (`z.iso.date`), listas fixas (`z.enum`) e o token do link (regex) não
// aceitam NUL pelo próprio formato.

import { z } from 'zod';
import { IMPORT_LIMIT_MESSAGE, IMPORT_LIMITS, IMPORT_TAGS_LIMIT_MESSAGE } from './import/limits';
import { collapseSpaces, nameKey } from './names';
import { isValidPhone, normalizePhone, PHONE_MAX_DIGITS, PHONE_MIN_DIGITS } from './phone';
import type { Role } from './policy';
import { isCalendarDate, PERIOD_MAX_YEAR, PERIOD_MIN_YEAR, type PeriodPreset } from './reports/periods';
import type { NoteChannel, StageKind } from './types';
import type { UserStatus } from './users';

// Sem o JIT do zod 4. Ele testa `new Function("")` na primeira montagem de um `z.object`; a CSP do
// portal (`default-src 'self'`, sem 'unsafe-eval') bloqueia o teste e o navegador registra uma
// violação de CSP no console a cada carga, mesmo com o erro capturado pelo zod. A configuração é
// global e é lida quando cada esquema é criado, por isso fica antes de todos os esquemas abaixo.
// Vale para o portal e para a API, que importam os esquemas daqui.
z.config({ jitless: true });

export const LIMITS = {
  visitorName: 255,
  organizationName: 120,
  userName: 120,
  workflowName: 100,
  stageName: 60,
  tagName: 40,
  email: 254,
  address: 300,
  origin: 255,
  visitorNotes: 2000,
  noteBody: 2000,
  passwordMin: 8,
  passwordMax: 200,
  expectedDaysMin: 1,
  expectedDaysMax: 365,
  tagsPerVisitor: 50,
  stagesPerWorkflow: 100,
} as const;

/** Paleta de cores de etapas e tags (a mesma da v1). */
export const COLORS = ['slate', 'blue', 'green', 'yellow', 'orange', 'red', 'purple', 'pink'] as const;
export type Color = (typeof COLORS)[number];

export const STAGE_KINDS = ['open', 'done', 'dropped'] as const satisfies readonly StageKind[];
export const NOTE_CHANNELS = ['whatsapp', 'ligacao', 'presencial', 'outro'] as const satisfies readonly NoteChannel[];
export const ROLES = ['gestor', 'acolhedor'] as const satisfies readonly Role[];
/** Situações que o Gestor pode escolher ao editar um usuário. */
export const EDITABLE_USER_STATUSES = ['active', 'deactivated'] as const satisfies readonly UserStatus[];

export const MESSAGES = {
  invalidBody: 'Dados inválidos: envie um objeto JSON.',
  fallback: 'Dados inválidos.',
  noChanges: 'Nenhuma alteração foi enviada.',
  phone: `Telefone deve ter de ${PHONE_MIN_DIGITS} a ${PHONE_MAX_DIGITS} dígitos`,
  email: 'E-mail inválido',
  firstVisitDate: 'Data da primeira visita inválida',
  expectedDays: `Prazo esperado deve ser um número inteiro entre ${LIMITS.expectedDaysMin} e ${LIMITS.expectedDaysMax} dias`,
  noteRequired: 'Escreva a anotação',
  noteTooLong: 'Anotação deve ter no máximo 2.000 caracteres',
  channelRequired: 'Escolha o canal do contato',
  passwordTooShort: `Senha deve ter pelo menos ${LIMITS.passwordMin} caracteres`,
  passwordTooLong: `Senha deve ter no máximo ${LIMITS.passwordMax} caracteres`,
  invalidLink: 'Link inválido ou incompleto',
} as const;

// ---------------------------------------------------------------------------
// Campos
// ---------------------------------------------------------------------------

const BODY = { error: MESSAGES.invalidBody };

/** Mensagem de tipo: ausente ou null usa `required`; qualquer outro tipo usa `wrongType`. */
function typeError(required: string, wrongType: string) {
  return (issue: { input?: unknown }) =>
    issue.input === undefined || issue.input === null ? required : wrongType;
}

/** Quantidade de caracteres (pontos de código), como o Postgres conta. */
function charCount(text: string): number {
  return Array.from(text).length;
}

function tooLong(label: string, max: number): string {
  return `${label} deve ter no máximo ${max} caracteres`;
}

/** `true` se o texto tem U+0000, que o Postgres não guarda (ver o cabeçalho). */
export function hasNul(value: string): boolean {
  return value.includes('\u0000');
}

/** Mensagem do campo com U+0000. */
export function invalidCharMessage(label: string): string {
  return `${label} contém um caractere inválido`;
}

/**
 * Texto digitado pelo usuário: `z.string` que recusa U+0000 com `nulMessage` antes das outras regras
 * do campo e sem rodá-las (`abort`), então o 422 cita só esse problema. Sem NUL, o campo tem as
 * mesmas mensagens e limites de antes.
 */
function text(nulMessage: string, params: Parameters<typeof z.string>[0]) {
  return z.string(params).refine((v) => !hasNul(v), { error: nulMessage, abort: true });
}

/**
 * Nome obrigatório, com espaços colapsados, de 1 a `max` caracteres.
 * Com `keyed`, a chave `nameKey` também precisa caber em `max` (coluna `name_key`).
 */
function requiredName(label: string, required: string, max: number, keyed: boolean) {
  const schema = text(invalidCharMessage(label), { error: typeError(required, `${label} deve ser um texto`) })
    .overwrite(collapseSpaces)
    .min(1, required)
    .max(max, tooLong(label, max));
  return keyed ? schema.refine((v) => nameKey(v).length <= max, tooLong(label, max)) : schema;
}

function optionalText(label: string, max: number) {
  return text(invalidCharMessage(label), { error: `${label} deve ser um texto` })
    .trim()
    .max(max, tooLong(label, max))
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();
}

/** Id (uuid) normalizado em minúsculas, para comparar com os ids do banco. */
function idField(invalid: string, required: string = invalid) {
  return z.guid({ error: typeError(required, invalid) }).overwrite((v) => v.toLowerCase());
}

/** Telefone opcional: aceita máscara e grava só os dígitos (Req. 6.5, 6.6). */
const optionalPhone = text(invalidCharMessage('Telefone'), { error: 'Telefone deve ser um texto' })
  .trim()
  .max(40, MESSAGES.phone)
  .refine((v) => v === '' || isValidPhone(normalizePhone(v)), MESSAGES.phone)
  .transform((v) => (v === '' ? null : normalizePhone(v)))
  .nullable()
  .optional();

const requiredEmail = text(invalidCharMessage('E-mail'), {
  error: typeError('Informe o e-mail', 'E-mail deve ser um texto'),
})
  .trim()
  .min(1, 'Informe o e-mail')
  .max(LIMITS.email, tooLong('E-mail', LIMITS.email))
  .regex(z.regexes.email, MESSAGES.email);

/** E-mail opcional do visitante (Req. 6.4). */
const optionalEmail = text(invalidCharMessage('E-mail'), { error: 'E-mail deve ser um texto' })
  .trim()
  .max(LIMITS.email, tooLong('E-mail', LIMITS.email))
  .refine((v) => v === '' || z.regexes.email.test(v), MESSAGES.email)
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional();

/**
 * Data 'AAAA-MM-DD' existente no calendário, entre 1900 e 2100.
 * Ausente, null ou '' viram undefined: na criação a API usa `todayInSaoPaulo`
 * (Req. 6.3); na edição, mantém a data atual.
 */
const optionalVisitDate = z.preprocess(
  (v) => (v === '' || v === null ? undefined : v),
  z.iso
    .date({ error: MESSAGES.firstVisitDate })
    .refine((v) => {
      const year = Number(v.slice(0, 4));
      return year >= 1900 && year <= 2100;
    }, MESSAGES.firstVisitDate)
    .optional(),
);

const tagIds = z
  .array(idField('Tag inválida'), { error: 'Tags inválidas' })
  .max(LIMITS.tagsPerVisitor, `Escolha no máximo ${LIMITS.tagsPerVisitor} tags`)
  .transform((ids) => [...new Set(ids)]);

const color = z.enum(COLORS, { error: typeError('Escolha a cor', 'Cor inválida') });

/** Prazo esperado em dias: inteiro de 1 a 365 ou null (sem prazo). (Req. 5.7) */
const expectedDays = z
  .int({ error: MESSAGES.expectedDays })
  .min(LIMITS.expectedDaysMin, MESSAGES.expectedDays)
  .max(LIMITS.expectedDaysMax, MESSAGES.expectedDays)
  .nullable();

const stageKind = z.enum(STAGE_KINDS, { error: 'Tipo de etapa inválido' });

const role = z.enum(ROLES, { error: typeError('Escolha o perfil', 'Perfil inválido') });

/** Senha nova: de 8 a 200 caracteres, sem trim e sem U+0000 (Req. 3.8). */
export const passwordSchema = text(invalidCharMessage('Senha'), {
  error: typeError('Informe a senha', 'Senha deve ser um texto'),
})
  .refine((v) => charCount(v) >= LIMITS.passwordMin, MESSAGES.passwordTooShort)
  .refine((v) => charCount(v) <= LIMITS.passwordMax, MESSAGES.passwordTooLong);

/**
 * Token de convite ou redefinição lido do fragmento do link. A regex já recusa o NUL; `text` só
 * mantém a regra igual à dos outros campos, com a mesma mensagem do link.
 */
const token = text(MESSAGES.invalidLink, { error: MESSAGES.invalidLink }).regex(
  /^[A-Za-z0-9_-]{16,128}$/,
  MESSAGES.invalidLink,
);

/** Id de rota ou de consulta. A API responde 404 quando ele é malformado. */
export const idSchema = idField('Identificador inválido');

function hasAnyField(value: Record<string, unknown>): boolean {
  return Object.values(value).some((v) => v !== undefined);
}

// ---------------------------------------------------------------------------
// Workflows e etapas
// ---------------------------------------------------------------------------

const workflowName = requiredName('Nome do workflow', 'Informe o nome do workflow', LIMITS.workflowName, true);

/** `POST /api/workflows` (Req. 5.1, 5.2). */
export const workflowCreateSchema = z.object(
  {
    name: workflowName,
    useTemplate: z.boolean({ error: 'Modelo inicial deve ser verdadeiro ou falso' }).default(false),
  },
  BODY,
);

/** `PATCH /api/workflows/:id` (Req. 5.3). */
export const workflowUpdateSchema = z.object({ name: workflowName }, BODY);

const stageName = requiredName('Nome da etapa', 'Informe o nome da etapa', LIMITS.stageName, true);

/** `POST /api/workflows/:id/stages` (Req. 5.4, 5.6, 5.7). */
export const stageCreateSchema = z.object(
  {
    name: stageName,
    color: color.default('slate'),
    expected_days: expectedDays.default(null),
    kind: stageKind.default('open'),
  },
  BODY,
);

/** `PATCH /api/workflows/:id/stages/:stageId` (Req. 5.5, 5.6, 5.7). */
export const stageUpdateSchema = z
  .object(
    {
      name: stageName.optional(),
      color: color.optional(),
      expected_days: expectedDays.optional(),
      kind: stageKind.optional(),
    },
    BODY,
  )
  .refine(hasAnyField, MESSAGES.noChanges);

/**
 * `PUT /api/workflows/:id/stages/order` (Req. 5.8). Aqui só tipo e tamanho;
 * a permutação exata é conferida por `validateOrder`.
 */
export const stageOrderSchema = z.object(
  {
    stage_ids: z
      .array(idField('Etapa inválida'), { error: 'Envie a lista de etapas' })
      .min(1, 'Envie a lista de etapas')
      .max(LIMITS.stagesPerWorkflow, `Um workflow tem no máximo ${LIMITS.stagesPerWorkflow} etapas`),
  },
  BODY,
);

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

const tagName = requiredName('Nome da tag', 'Informe o nome da tag', LIMITS.tagName, true);

/** `POST /api/tags` (Req. 8.1, 8.2). */
export const tagCreateSchema = z.object({ name: tagName, color }, BODY);

/** `PATCH /api/tags/:id` (Req. 8.3). */
export const tagUpdateSchema = z
  .object({ name: tagName.optional(), color: color.optional() }, BODY)
  .refine(hasAnyField, MESSAGES.noChanges);

// ---------------------------------------------------------------------------
// Visitantes
// ---------------------------------------------------------------------------

const visitorFields = {
  full_name: requiredName('Nome', 'Informe o nome do visitante', LIMITS.visitorName, false),
  phone: optionalPhone,
  email: optionalEmail,
  address: optionalText('Endereço', LIMITS.address),
  first_visit_date: optionalVisitDate,
  origin: optionalText('Origem', LIMITS.origin),
  notes: optionalText('Observações', LIMITS.visitorNotes),
  /** O Acolhedor não escolhe: a API aplica `resolveResponsible` (Req. 6.7, 6.8). */
  responsible_id: idField('Responsável inválido').nullable().optional(),
};

/** `POST /api/workflows/:id/visitors` (Req. 6.1–6.8). */
export const visitorCreateSchema = z.object(
  {
    ...visitorFields,
    /** Etapa inicial; sem ela, a API usa a primeira do workflow (Req. 6.1). */
    stage_id: idField('Etapa inválida').optional(),
    tag_ids: tagIds.default([]),
  },
  BODY,
);

/** `PATCH /api/visitors/:id`. Só os campos enviados mudam. A etapa muda por `/move`. */
export const visitorUpdateSchema = z
  .object(
    {
      ...visitorFields,
      full_name: visitorFields.full_name.optional(),
      tag_ids: tagIds.optional(),
    },
    BODY,
  )
  .refine(hasAnyField, MESSAGES.noChanges);

/** `POST /api/visitors/:id/move` (Req. 10.5, 10.7). */
export const visitorMoveSchema = z.object(
  { stage_id: idField('Etapa de destino inválida', 'Escolha a etapa de destino') },
  BODY,
);

// ---------------------------------------------------------------------------
// Anotações
// ---------------------------------------------------------------------------

/** Texto de 1 a 2.000 caracteres depois do trim; só espaços é recusado (Req. 11.1). */
const noteBody = text(invalidCharMessage('Anotação'), {
  error: typeError(MESSAGES.noteRequired, 'Anotação deve ser um texto'),
})
  .trim()
  .min(1, MESSAGES.noteRequired)
  .max(LIMITS.noteBody, MESSAGES.noteTooLong);

const isContact = z.boolean({ error: 'Contato realizado deve ser verdadeiro ou falso' });
const channel = z.enum(NOTE_CHANNELS, { error: 'Canal de contato inválido' });

/**
 * `POST /api/visitors/:id/notes` (Req. 11.1, 11.2). Contato exige canal; sem
 * contato, o canal é descartado.
 */
export const noteCreateSchema = z
  .object({ body: noteBody, is_contact: isContact.default(false), channel: channel.nullable().optional() }, BODY)
  .refine((n) => !n.is_contact || n.channel != null, { error: MESSAGES.channelRequired, path: ['channel'] })
  .transform((n) => ({
    body: n.body,
    is_contact: n.is_contact,
    channel: n.is_contact ? (n.channel ?? null) : null,
  }));

/**
 * `PATCH /api/notes/:id` (Req. 11.3). `is_contact` e `channel` andam juntos:
 * quando `is_contact` vem, `channel` sai definido (null se não for contato).
 */
export const noteUpdateSchema = z
  .object({ body: noteBody.optional(), is_contact: isContact.optional(), channel: channel.nullable().optional() }, BODY)
  .refine(hasAnyField, MESSAGES.noChanges)
  .refine((n) => n.channel === undefined || n.is_contact !== undefined, {
    error: 'Informe se a anotação é um contato realizado',
    path: ['is_contact'],
  })
  .refine((n) => n.is_contact !== true || n.channel != null, { error: MESSAGES.channelRequired, path: ['channel'] })
  .transform((n) => ({
    body: n.body,
    is_contact: n.is_contact,
    channel: n.is_contact === undefined ? undefined : n.is_contact ? (n.channel ?? null) : null,
  }));

// ---------------------------------------------------------------------------
// Importação de planilha
// ---------------------------------------------------------------------------

/**
 * Linha lida da planilha (`RawRow` de import/types.ts), com as células como texto. Aqui só o tipo:
 * nome vazio, telefone fora do formato e textos longos não recusam o corpo, viram o status da linha
 * em `classifyRows` (Req. 12.7). Os textos não passam por `text()`: `classifyRows` troca caracteres
 * de controle (inclusive U+0000) por espaço no nome e no endereço e deixa só os dígitos do telefone,
 * então nada disso chega ao banco. O tamanho total do corpo é limitado pela API (`IMPORT_LIMITS`).
 */
const importRow = z.object(
  {
    name: z.string({ error: 'Nome da linha deve ser um texto' }),
    phone: z.string({ error: 'Telefone da linha deve ser um texto' }),
    address: z.string({ error: 'Endereço da linha deve ser um texto' }).nullable().optional(),
  },
  { error: 'Linha da planilha inválida' },
);

const importRows = z
  .array(importRow, { error: 'Envie as linhas da planilha' })
  .min(1, 'A planilha não tem linhas de dados')
  .max(IMPORT_LIMITS.maxRows, IMPORT_LIMIT_MESSAGE);

const importWorkflowId = idField('Workflow inválido', 'Escolha o workflow de destino');

/**
 * Tags da importação: no máximo `IMPORT_LIMITS.maxTags` (5), menos que as 50 do visitante, para a
 * importação de 2.000 linhas caber no tempo da Lambda (ver `IMPORT_LIMITS`). Repetidas saem.
 */
const importTagIds = z
  .array(idField('Tag inválida'), { error: 'Tags inválidas' })
  .max(IMPORT_LIMITS.maxTags, IMPORT_TAGS_LIMIT_MESSAGE)
  .transform((ids) => [...new Set(ids)]);

/** `POST /api/imports/preview` (Req. 12.6–12.8). */
export const importPreviewSchema = z.object({ workflow_id: importWorkflowId, rows: importRows }, BODY);

/** `POST /api/imports` (Req. 12.9–12.11). Sem `stage_id`, a primeira etapa do workflow. */
export const importRunSchema = z.object(
  {
    workflow_id: importWorkflowId,
    stage_id: idField('Etapa inválida').optional(),
    responsible_id: idField('Responsável inválido').nullable().optional(),
    tag_ids: importTagIds.default([]),
    include_duplicates: z.boolean({ error: 'Incluir duplicados deve ser verdadeiro ou falso' }).default(false),
    rows: importRows,
  },
  BODY,
);

// ---------------------------------------------------------------------------
// Usuários e autenticação
// ---------------------------------------------------------------------------

const userName = requiredName('Nome', 'Informe o nome', LIMITS.userName, false);

/** `POST /api/users` (Req. 4.1). A API calcula `email_key` para a unicidade (Req. 4.2). */
export const userCreateSchema = z.object({ name: userName, email: requiredEmail, role, phone: optionalPhone }, BODY);

/**
 * CLI `create-org` do Operador_Plataforma (Req. 2.1): a Organização e o primeiro Gestor. O nome da
 * Organização não tem chave de unicidade (`organizations` não tem UNIQUE no nome).
 */
export const organizationCreateSchema = z.object(
  {
    name: requiredName('Nome da organização', 'Informe o nome da organização', LIMITS.organizationName, false),
    gestor_name: userName,
    gestor_email: requiredEmail,
  },
  BODY,
);

/** `PATCH /api/users/:id` (Req. 4.3, 4.4). */
export const userUpdateSchema = z
  .object(
    {
      name: userName.optional(),
      phone: optionalPhone,
      role: role.optional(),
      status: z.enum(EDITABLE_USER_STATUSES, { error: 'Situação inválida' }).optional(),
    },
    BODY,
  )
  .refine(hasAnyField, MESSAGES.noChanges);

/**
 * E-mail do login e da recuperação: sem checar o formato, para não barrar
 * contas antigas e não responder diferente para e-mails desconhecidos.
 * Também aceita U+0000 (`z.string`, não `text`): a rota responde como a um e-mail desconhecido.
 */
const loginEmail = z
  .string({ error: typeError('Informe o e-mail', 'E-mail deve ser um texto') })
  .trim()
  .min(1, 'Informe o e-mail')
  .max(LIMITS.email, tooLong('E-mail', LIMITS.email));

/**
 * `POST /api/auth/login`. A senha não tem mínimo nem recusa U+0000 aqui: senha errada recebe a
 * mensagem genérica (Req. 3.2), e a rota trata o NUL como senha errada.
 */
export const loginSchema = z.object(
  {
    email: loginEmail,
    password: z
      .string({ error: typeError('Informe a senha', 'Senha deve ser um texto') })
      .min(1, 'Informe a senha')
      .refine((v) => charCount(v) <= LIMITS.passwordMax, MESSAGES.passwordTooLong),
  },
  BODY,
);

/** `POST /api/auth/accept-invite` (Req. 3.4, 3.8). */
export const acceptInviteSchema = z.object({ token, password: passwordSchema }, BODY);

/** `POST /api/auth/forgot` (Req. 3.6). */
export const forgotPasswordSchema = z.object({ email: loginEmail }, BODY);

/** `POST /api/auth/reset` (Req. 3.6, 3.8). */
export const resetPasswordSchema = z.object({ token, password: passwordSchema }, BODY);

// ---------------------------------------------------------------------------
// Relatórios (`GET /api/reports`, Req. 13.4, 13.5)
// ---------------------------------------------------------------------------

export const REPORT_PERIOD_PRESETS = ['week', 'month', 'year', 'custom'] as const satisfies readonly PeriodPreset[];

/** Máximo de tags no filtro do relatório. */
export const REPORT_MAX_TAGS = 50;

/** Parâmetros da query string do relatório. `tag_ids` é o único que aceita vários valores. */
export const REPORT_QUERY_KEYS = ['workflow_id', 'tag_ids', 'responsible_id', 'preset', 'ref', 'from', 'to'] as const;

export const REPORT_MESSAGES = {
  workflow: 'Workflow inválido',
  tag: 'Tag inválida',
  tags: 'Tags inválidas',
  tooManyTags: `Escolha no máximo ${REPORT_MAX_TAGS} tags`,
  responsible: 'Responsável inválido',
  preset: 'Tipo de período inválido',
  ref: 'Data de referência do período inválida',
  from: 'Data inicial do período inválida',
  to: 'Data final do período inválida',
  fromRequired: 'Informe a data inicial do período',
  toRequired: 'Informe a data final do período',
  order: 'A data inicial do período deve ser anterior ou igual à data final',
  datesOnlyCustom: 'As datas inicial e final só valem no período personalizado',
} as const;

/** Data 'AAAA-MM-DD' que existe no calendário, entre 1900 e 2100 (as mesmas regras de `resolvePeriod`). */
function periodDate(message: string) {
  return z.string({ error: message }).refine((v) => {
    if (!isCalendarDate(v)) return false;
    const year = Number(v.slice(0, 4));
    return year >= PERIOD_MIN_YEAR && year <= PERIOD_MAX_YEAR;
  }, message);
}

/**
 * Filtros de `GET /api/reports`, já em objeto (`reportQueryInput` converte a query string).
 * - `workflow_id`, `tag_ids` (qualquer uma das tags) e `responsible_id` (só o Gestor; a API recusa
 *   o do Acolhedor com 403 antes deste esquema): opcionais.
 * - `preset`: `week`, `month` (padrão), `year` ou `custom`.
 * - `week`, `month` e `year`: o Período que contém `ref` (padrão: hoje em São Paulo, a API
 *   completa). `from` e `to` são recusados, para que não pareçam valer.
 * - `custom`: `from` e `to` obrigatórios, com `from <= to`; `ref` é ignorada.
 * Datas 'AAAA-MM-DD' de 1900 a 2100. Mensagens em português com o campo, como os demais esquemas.
 */
export const reportQuerySchema = z
  .object(
    {
      workflow_id: idField(REPORT_MESSAGES.workflow).optional(),
      tag_ids: z
        .array(idField(REPORT_MESSAGES.tag), { error: REPORT_MESSAGES.tags })
        .max(REPORT_MAX_TAGS, REPORT_MESSAGES.tooManyTags)
        .transform((ids) => [...new Set(ids)])
        .optional(),
      responsible_id: idField(REPORT_MESSAGES.responsible).optional(),
      preset: z.enum(REPORT_PERIOD_PRESETS, { error: REPORT_MESSAGES.preset }).default('month'),
      ref: periodDate(REPORT_MESSAGES.ref).optional(),
      from: periodDate(REPORT_MESSAGES.from).optional(),
      to: periodDate(REPORT_MESSAGES.to).optional(),
    },
    BODY,
  )
  .refine((q) => q.preset === 'custom' || q.from === undefined, {
    error: REPORT_MESSAGES.datesOnlyCustom,
    path: ['from'],
  })
  .refine((q) => q.preset === 'custom' || q.to === undefined, { error: REPORT_MESSAGES.datesOnlyCustom, path: ['to'] })
  .refine((q) => q.preset !== 'custom' || q.from !== undefined, { error: REPORT_MESSAGES.fromRequired, path: ['from'] })
  .refine((q) => q.preset !== 'custom' || q.to !== undefined, { error: REPORT_MESSAGES.toRequired, path: ['to'] })
  .refine((q) => q.preset !== 'custom' || q.from === undefined || q.to === undefined || q.from <= q.to, {
    error: REPORT_MESSAGES.order,
    path: ['from'],
  });

/** O que `reportQueryInput` lê: `URLSearchParams` no navegador e na API. */
export type QueryParams = { getAll(name: string): string[] };

/**
 * Query string do relatório como objeto para `reportQuerySchema`. Valores vazios contam como
 * ausentes. `tag_ids` aceita a chave repetida (como o `api-client` do portal manda listas) e
 * valores separados por vírgula. Os outros parâmetros repetidos viram lista, que o esquema recusa
 * com a mensagem do campo. Chaves desconhecidas são ignoradas.
 */
export function reportQueryInput(params: QueryParams): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const key of REPORT_QUERY_KEYS) {
    const values = params.getAll(key);
    if (key === 'tag_ids') {
      const ids = values.flatMap((v) => v.split(',')).map((v) => v.trim()).filter((v) => v !== '');
      if (ids.length > 0) out[key] = ids;
      continue;
    }
    const present = values.map((v) => v.trim()).filter((v) => v !== '');
    if (present.length === 1) out[key] = present[0] as string;
    else if (present.length > 1) out[key] = present;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tipos e parse
// ---------------------------------------------------------------------------

export type WorkflowCreateInput = z.output<typeof workflowCreateSchema>;
export type WorkflowUpdateInput = z.output<typeof workflowUpdateSchema>;
export type StageCreateInput = z.output<typeof stageCreateSchema>;
export type StageUpdateInput = z.output<typeof stageUpdateSchema>;
export type StageOrderInput = z.output<typeof stageOrderSchema>;
export type TagCreateInput = z.output<typeof tagCreateSchema>;
export type TagUpdateInput = z.output<typeof tagUpdateSchema>;
export type VisitorCreateInput = z.output<typeof visitorCreateSchema>;
export type VisitorUpdateInput = z.output<typeof visitorUpdateSchema>;
export type VisitorMoveInput = z.output<typeof visitorMoveSchema>;
export type NoteCreateInput = z.output<typeof noteCreateSchema>;
export type NoteUpdateInput = z.output<typeof noteUpdateSchema>;
export type ImportPreviewInput = z.output<typeof importPreviewSchema>;
export type ImportRunInput = z.output<typeof importRunSchema>;
export type UserCreateInput = z.output<typeof userCreateSchema>;
export type OrganizationCreateInput = z.output<typeof organizationCreateSchema>;
export type UserUpdateInput = z.output<typeof userUpdateSchema>;
export type LoginInput = z.output<typeof loginSchema>;
export type AcceptInviteInput = z.output<typeof acceptInviteSchema>;
export type ForgotPasswordInput = z.output<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.output<typeof resetPasswordSchema>;
export type ReportQuery = z.output<typeof reportQuerySchema>;

export type ParseResult<T> =
  | { ok: true; data: T }
  | { ok: false; message: string; /** Caminho do campo, por exemplo 'phone'; null no corpo inteiro. */ field: string | null };

/**
 * Valida a entrada e devolve o primeiro erro em português (a API responde 422
 * com essa mensagem). Qualquer problema sem mensagem própria vira "Dados inválidos.".
 */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): ParseResult<z.output<S>> {
  const result = schema.safeParse(input, { error: () => MESSAGES.fallback });
  if (result.success) return { ok: true, data: result.data };
  const issue = result.error.issues[0];
  if (!issue) return { ok: false, message: MESSAGES.fallback, field: null };
  return {
    ok: false,
    message: issue.message,
    field: issue.path.length > 0 ? issue.path.map(String).join('.') : null,
  };
}
