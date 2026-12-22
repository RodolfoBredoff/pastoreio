// Mapeamento puro do export da v1 para as linhas do Sistema_Visitantes (Ferramenta_Migração, tarefa
// 21.2; design "Ferramenta_Migração" e "Data Models"; Req. 14.2–14.5).
//
// Entrada: um export validado por `parseV1Export` (v1-export.ts). Saída (`MappedData`): as linhas de
// cada tabela de destino, com exatamente as colunas do DDL (api/src/db/migrations), as contagens
// origem × destino (Req. 14.6) e a lista de avisos. Sem I/O e sem relógio: o mesmo export com o mesmo
// `opts.now` dá sempre a mesma saída. run.ts (21.4) grava as tabelas na ordem de `MAPPED_TABLES` com
// `INSERT ... ON CONFLICT (legacy_id) DO NOTHING`. Referência quebrada entre as listas (o que
// `parseV1Export` recusa) lança `MapV1Error`: o mapeamento não adivinha dado que falta.
//
// Ids de destino: UUID v5 (RFC 9562, SHA-1) com o namespace fixo `ID_NAMESPACE` e o nome
// `<tabela>:<id da v1>` (`destinationId`). Motivos:
// - rodar de novo gera os mesmos ids, então as referências de um lote novo apontam para as linhas já
//   gravadas e o `ON CONFLICT (legacy_id) DO NOTHING` não duplica nada (Req. 14.7);
// - o id novo é diferente do da v1 (que fica em `legacy_id`) e não colide entre tabelas, porque o
//   nome leva a tabela;
// - o namespace não pode mudar depois da primeira gravação em produção.
// Toda tabela gravada tem `legacy_id` no DDL. `tags` e `visitor_tags` não têm, mas a v1 não tem tags
// e o mapeamento não gera linhas para elas.
//
// Regras (entre parênteses, quando o design não dizia e a escolha foi feita aqui):
// - Organização: uma por organização do export, com nome limpo (`cleanName`, 120) e `created_at` da
//   v1 (`opts.now` quando a v1 tem NULL).
// - Usuários (Req. 14.3): coordenador → Gestor; líder ou secretário → Acolhedor, só se aparece como
//   `created_by` de workflow, card ou evento. Todos `invited`, sem senha e sem telefone,
//   `created_at = updated_at = opts.now` (a v1 não exporta a data dos líderes). E-mail com trim,
//   `email_key` por `emailKey`. Não viram conta (com aviso):
//   - quem é de organização que não está no export (o líder trocou de organização);
//   - e-mail vazio, com U+0000 ou maior que 254 caracteres (e-mail fora do formato vira conta, com
//     aviso, porque o convite não vai chegar);
//   - (e-mail repetido sem diferenciar maiúsculas: `users.email_key` é único no sistema inteiro, então
//     fica uma conta só, a do Gestor ou, entre iguais, a de menor id da v1. Os outros da mesma
//     organização passam a apontar para essa conta; os de outra organização ficam sem conta.)
// - Referências a usuário (`responsible_id`, `created_by`, `author_id`, `actor_id`): (só apontam para
//   conta migrada na mesma organização do registro, para não ligar dados de uma igreja a uma conta de
//   outra; senão ficam NULL, com um aviso por usuário e organização). Os nomes (`author_name`,
//   `actor_name`) são sempre os da v1.
// - Responsável (Req. 14.4): a conta do criador do card quando ele era líder ou secretário; vazio se o
//   criador era coordenador, foi removido (NULL) ou não tem conta na organização.
// - Workflows: todos, inclusive arquivados, com `archived_at`, `name_key = nameKey(name)` e
//   `unique_slot = 'active'` ou o próprio id quando arquivado (como o arquivamento da API). (Dois
//   ativos com o mesmo `name_key` na organização: o segundo ganha o sufixo " (2)", com aviso.)
// - Etapas: posições recompactadas para 0..n-1 na ordem da v1 (posição, criação, id); tipo igual;
//   (cor fora da paleta `COLORS` vira 'slate'; `expected_days` acima de 365 vira 365 e abaixo de 1
//   vira NULL; nome repetido no workflow ganha sufixo; tudo com aviso).
// - Visitantes: nome por `cleanName` (255); `invited_by` ("Convidado por") vai para `origin` (Req.
//   6.2: "origem ou quem convidou"); observações em `notes`; `first_visit_date`, `stage_entered_at`,
//   `created_at` e `updated_at` da v1; `visible = true`; e-mail, endereço e importação vazios.
//   (Telefone: só dígitos por `normalizePhone`. Se não tiver de 10 a 13 dígitos, `phone` fica NULL e o
//   texto original vai para a primeira linha das observações, "Telefone da v1: ...", com aviso. Assim
//   todo telefone gravado é válido, como a API exige, e nada se perde.)
//   (O pequeno grupo do card, `group_id`, não tem lugar no sistema novo: não é copiado, com um aviso
//   por organização com a quantidade.)
// - Eventos `note` → `notes` (não `visitor_events`), sem marcação de contato e sem canal, com
//   `author_id`, `author_name` (o nome do líder; "Usuário removido" quando a v1 tem NULL), o texto e
//   `created_at` da v1.
// - Eventos `created`, `moved` e `edited` → `visitor_events` com `origin = 'migracao'`, ator e data da
//   v1. `created` leva `to_*` da etapa inicial, como a API. `moved` leva ids, nomes, posições, `to_kind`
//   e `movement_status = movementStatus(origem, destino)` com as etapas atuais (posições já
//   recompactadas), e `from_stage_entered_at` = data do evento `created` ou `moved` anterior do mesmo
//   card, ou a criação do card se não houver. Nomes de etapa vêm do evento (o nome da época); sem nome
//   no evento, o da etapa atual.
//   (Etapa excluída na v1 ou de outro workflow: id, posição e tipo ficam NULL e o nome do evento fica.
//   Sem as posições, o status fica NULL, a não ser que o destino seja concluído ou encerrado, que
//   decidem sozinhos. Entrada anterior depois da própria movimentação (dado incoerente):
//   `from_stage_entered_at` NULL. Tudo com aviso.)
// - Textos: (U+0000, que o Postgres não grava: nos nomes vira espaço, pelo `cleanName`; nos textos
//   livres vira U+FFFD, para ficar visível. Texto maior que a coluna é cortado, contando caracteres
//   como o Postgres. Nome vazio recebe um texto padrão. Tudo com aviso.)
//
// Datas: as strings do export são mantidas como estão (com microssegundos; o `Date` do JavaScript
// guardaria só milissegundos). O formato é fixo (`AAAA-MM-DDTHH:MM:SS.ffffffZ`), então comparar o
// texto ordena certo, inclusive pelos microssegundos.
//
// Avisos: `entity` e `legacyId` dizem qual registro da v1; `message` em pt-BR, sem nome, e-mail,
// telefone nem texto do registro, para que o relatório do run.ts possa ir para o terminal.
import { createHash } from 'node:crypto';
import { emailKey } from '@visitantes/shared/email';
import { movementStatus } from '@visitantes/shared/movement';
import { cleanName, collapseSpaces, nameKey } from '@visitantes/shared/names';
import { isValidPhone, normalizePhone } from '@visitantes/shared/phone';
import type { Role } from '@visitantes/shared/policy';
import type { MovementStatus, StageKind } from '@visitantes/shared/types';
import { COLORS, hasNul, LIMITS, type Color } from '@visitantes/shared/validation';
import { z } from 'zod';
import type { V1Event, V1Export, V1Role, V1Visitor } from './v1-export.ts';

// ---------------------------------------------------------------------------
// Linhas de destino (colunas do DDL, em snake_case)
// ---------------------------------------------------------------------------

/** Data e hora ISO 8601 em UTC: a string do export (microssegundos) ou `opts.now.toISOString()`. */
export type Timestamp = string;

/** `organizations` (001) */
export interface OrganizationRow {
  id: string;
  name: string;
  legacy_id: string;
  created_at: Timestamp;
}

/** `users` (002) */
export interface UserRow {
  id: string;
  organization_id: string;
  name: string;
  email: string;
  email_key: string;
  phone: null;
  role: Role;
  status: 'invited';
  password_hash: null;
  legacy_id: string;
  created_at: Timestamp;
  updated_at: Timestamp;
}

/** `workflows` (006) */
export interface WorkflowRow {
  id: string;
  organization_id: string;
  name: string;
  name_key: string;
  /** 'active' ou o próprio `id` quando arquivado */
  unique_slot: string;
  archived_at: Timestamp | null;
  created_by: string | null;
  legacy_id: string;
  created_at: Timestamp;
}

/** `stages` (007) */
export interface StageRow {
  id: string;
  organization_id: string;
  workflow_id: string;
  name: string;
  name_key: string;
  position: number;
  color: Color;
  expected_days: number | null;
  kind: StageKind;
  legacy_id: string;
  created_at: Timestamp;
}

/** `visitors` (009) */
export interface VisitorRow {
  id: string;
  organization_id: string;
  workflow_id: string;
  stage_id: string;
  responsible_id: string | null;
  created_by: string | null;
  full_name: string;
  phone: string | null;
  email: null;
  address: null;
  /** AAAA-MM-DD */
  first_visit_date: string;
  origin: string | null;
  notes: string | null;
  stage_entered_at: Timestamp;
  visible: true;
  import_id: null;
  legacy_id: string;
  created_at: Timestamp;
  updated_at: Timestamp;
}

/** `notes` (016) */
export interface NoteRow {
  id: string;
  organization_id: string;
  visitor_id: string;
  author_id: string | null;
  author_name: string;
  body: string;
  is_contact: false;
  channel: null;
  created_at: Timestamp;
  edited_at: null;
  legacy_id: string;
}

/** `visitor_events` (019) */
export interface VisitorEventRow {
  id: string;
  organization_id: string;
  visitor_id: string;
  type: 'created' | 'moved' | 'edited';
  origin: 'migracao';
  from_stage_id: string | null;
  to_stage_id: string | null;
  from_stage_name: string | null;
  to_stage_name: string | null;
  from_position: number | null;
  to_position: number | null;
  to_kind: StageKind | null;
  movement_status: MovementStatus | null;
  from_stage_entered_at: Timestamp | null;
  from_responsible_name: null;
  to_responsible_name: null;
  actor_id: string | null;
  actor_name: string | null;
  created_at: Timestamp;
  legacy_id: string;
}

/** Tabelas gravadas, na ordem de inserção (as chaves estrangeiras vêm antes de quem as usa). */
export const MAPPED_TABLES = ['organizations', 'users', 'workflows', 'stages', 'visitors', 'notes', 'visitor_events'] as const;
export type MappedTable = (typeof MAPPED_TABLES)[number];

export interface MappedRows {
  organizations: OrganizationRow[];
  users: UserRow[];
  workflows: WorkflowRow[];
  stages: StageRow[];
  visitors: VisitorRow[];
  notes: NoteRow[];
  visitor_events: VisitorEventRow[];
}

/** Quantidade na v1 e quantidade de linhas geradas. */
export interface EntityCount {
  source: number;
  mapped: number;
}

/**
 * Contagens para o relatório origem × destino (Req. 14.6). As chaves são as tabelas de destino:
 * `notes.source` são os eventos `note` da v1 e `visitor_events.source` os outros eventos.
 * `users.mapped` pode ser menor que `users.source` (e-mail repetido, organização fora do export);
 * os avisos dizem por quê.
 */
export interface MappingCounts {
  organizations: EntityCount;
  users: EntityCount & { gestor: number; acolhedor: number };
  workflows: EntityCount & { archived: number };
  stages: EntityCount;
  visitors: EntityCount;
  notes: EntityCount;
  visitor_events: EntityCount & { byType: { created: EntityCount; moved: EntityCount; edited: EntityCount } };
}

export type WarningEntity = 'organization' | 'user' | 'workflow' | 'stage' | 'visitor' | 'event';

export type WarningCode =
  /** Organização sem nenhum Gestor migrado: o Operador cria um com create-org. */
  | 'organization_without_gestor'
  /** Cards da organização tinham pequeno grupo (`group_id`), que não é copiado. */
  | 'visitor_group_dropped'
  /** Líder ou secretário que não aparece em nenhum dado da v1: não vira conta (Req. 14.3). */
  | 'user_not_involved'
  /** Usuário de organização que não está no export: não vira conta. */
  | 'user_organization_not_exported'
  /** E-mail vazio, com U+0000 ou longo demais: não vira conta. */
  | 'user_email_unusable'
  /** E-mail fora do formato: vira conta, mas o convite não vai chegar. */
  | 'user_email_invalid'
  /** E-mail igual ao de outro usuário (sem diferenciar maiúsculas): fica uma conta só. */
  | 'user_duplicate_email'
  /** Referências a um usuário sem conta na organização do registro ficaram NULL (nomes mantidos). */
  | 'user_reference_cleared'
  /** Nome repetido (workflow ativo na organização, etapa no workflow) ganhou sufixo. */
  | 'name_renamed'
  | 'stage_color_fallback'
  | 'stage_expected_days_adjusted'
  /** Telefone fora de 10 a 13 dígitos: foi para as observações. */
  | 'visitor_phone_moved_to_notes'
  /** Etapa do evento excluída na v1 ou de outro workflow: id, posição e tipo NULL, nome mantido. */
  | 'event_stage_missing'
  /** Movimentação sem status calculável (faltam as posições). */
  | 'event_status_unknown'
  /** Entrada na etapa de origem depois da própria movimentação: `from_stage_entered_at` NULL. */
  | 'event_stage_entered_unknown'
  /** U+0000 trocado (espaço nos nomes, U+FFFD nos textos livres). */
  | 'text_nul'
  /** Texto cortado no tamanho da coluna. */
  | 'text_truncated'
  /** Texto obrigatório vazio: recebeu o texto padrão de `PLACEHOLDERS`. */
  | 'text_empty';

export interface MappingWarning {
  entity: WarningEntity;
  /** Id da v1 do registro (o `legacy_id`, mesmo quando a linha não foi criada) */
  legacyId: string;
  code: WarningCode;
  message: string;
}

export interface MappedData extends MappedRows {
  counts: MappingCounts;
  warnings: MappingWarning[];
}

export type MapV1Options = {
  /** Instante da migração: `created_at` e `updated_at` dos usuários e data de organização sem data. */
  now: Date;
};

/** Export com referência quebrada entre as listas (o que `parseV1Export` recusa). */
export class MapV1Error extends Error {
  override name = 'MapV1Error';
}

// ---------------------------------------------------------------------------
// Constantes e ids
// ---------------------------------------------------------------------------

/** Namespace dos ids de destino. Fixo: mudar depois de gravar em produção duplicaria tudo. */
export const ID_NAMESPACE = '710a883f-a8a1-4df2-9314-e8e180ebc0d9';

/** Textos usados quando o campo obrigatório vem vazio ou o autor foi removido na v1. */
export const PLACEHOLDERS = {
  organizationName: 'Organização sem nome',
  userName: 'Usuário sem nome',
  workflowName: 'Workflow sem nome',
  stageName: 'Etapa sem nome',
  visitorName: 'Visitante sem nome',
  /** `notes.author_name` quando a v1 tem `created_by` NULL (o líder foi removido) */
  removedUser: 'Usuário removido',
  emptyNote: '(anotação sem texto na v1)',
} as const;

/** Primeira linha das observações quando o telefone da v1 não é válido. */
export const PHONE_NOTE_PREFIX = 'Telefone da v1: ';

/** Troca do U+0000 nos textos livres. */
export const NUL_REPLACEMENT = '\uFFFD';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UUID v5 (RFC 9562): SHA-1 do namespace e do nome em UTF-8, com versão 5 e variante RFC. */
export function uuidV5(name: string, namespace: string = ID_NAMESPACE): string {
  if (!UUID.test(namespace)) throw new Error(`Namespace inválido: ${namespace}`);
  const bytes = createHash('sha1')
    .update(Buffer.from(namespace.replaceAll('-', ''), 'hex'))
    .update(name, 'utf8')
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Id de destino de um registro da v1: o mesmo em toda execução. */
export function destinationId(table: MappedTable, legacyId: string): string {
  return uuidV5(`${table}:${legacy(legacyId)}`);
}

/** Id da v1 normalizado (o Postgres gera em minúsculas; aqui é só garantia para as chaves dos mapas). */
function legacy(id: string): string {
  return id.toLowerCase();
}

const ROLE_BY_V1: Record<V1Role, Role> = { coordinator: 'gestor', leader: 'acolhedor', secretary: 'acolhedor' };

const EVENT_RANK: Record<V1Event['type'], number> = { created: 0, moved: 1, note: 1, edited: 1 };

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Caracteres como o Postgres conta em `varchar(n)` (pontos de código). */
function charCount(text: string): number {
  return Array.from(text).length;
}

// ---------------------------------------------------------------------------
// Avisos e textos
// ---------------------------------------------------------------------------

type Ref = { entity: WarningEntity; legacyId: string };

class Warnings {
  readonly list: MappingWarning[] = [];

  add(ref: Ref, code: WarningCode, message: string): void {
    this.list.push({ entity: ref.entity, legacyId: ref.legacyId, code, message });
  }

  /**
   * Nome limpo por `cleanName` (U+0000 e outros controles viram espaço) em até `max` caracteres.
   * Vazio depois de limpo: `fallback`, ou '' se não houver.
   */
  name(ref: Ref, column: string, raw: string, max: number, fallback?: string): string {
    if (hasNul(raw)) this.add(ref, 'text_nul', `${column}: U+0000 trocado por espaço`);
    const full = collapseSpaces(raw);
    const clean = cleanName(raw, max);
    if (clean.length < full.length) this.add(ref, 'text_truncated', `${column}: cortado em ${max} caracteres`);
    if (clean === '' && fallback !== undefined) {
      this.add(ref, 'text_empty', `${column}: vazio na v1, gravado como "${fallback}"`);
      return fallback;
    }
    return clean;
  }

  /** Texto livre: U+0000 vira U+FFFD, trim, vazio vira null, corte em `max` caracteres. */
  text(ref: Ref, column: string, raw: string | null, max: number): string | null {
    if (raw === null) return null;
    let text = raw;
    if (hasNul(text)) {
      text = text.replaceAll('\u0000', NUL_REPLACEMENT);
      this.add(ref, 'text_nul', `${column}: U+0000 trocado por U+FFFD`);
    }
    text = text.trim();
    if (text === '') return null;
    if (charCount(text) > max) {
      text = Array.from(text).slice(0, max).join('').trimEnd();
      this.add(ref, 'text_truncated', `${column}: cortado em ${max} caracteres`);
    }
    return text;
  }
}

/** Corta o nome até a chave (`nameKey`, que pode crescer em NFC) caber em `max`. */
function fitKey(name: string, max: number): { name: string; key: string } {
  let current = name;
  let key = nameKey(current);
  while (key.length > max && current.length > 0) {
    current = cleanName(current, current.length - 1);
    key = nameKey(current);
  }
  return { name: current, key };
}

/**
 * Nome com chave livre em `taken`: o próprio nome ou, se a chave já existe, o nome com " (2)",
 * " (3)"... (cortando o nome, nunca o sufixo, para caber em `max`). Marca a chave como usada.
 * Exportada para reconcile.ts (21.4), que usa a mesma regra contra os workflows já existentes.
 */
export function uniqueName(name: string, max: number, taken: Set<string>): { name: string; key: string; suffix: number | null } {
  let candidate = fitKey(name, max);
  let n = 1;
  while (taken.has(candidate.key)) {
    n++;
    const suffix = ` (${n})`;
    let base = name;
    while (base.length > 0 && nameKey(`${base}${suffix}`).length > max) base = cleanName(base, base.length - 1);
    candidate = { name: collapseSpaces(`${base}${suffix}`), key: nameKey(`${base}${suffix}`) };
  }
  taken.add(candidate.key);
  return { ...candidate, suffix: n > 1 ? n : null };
}

function need<K, V>(map: Map<K, V>, key: K, what: string): V {
  const value = map.get(key);
  if (value === undefined) throw new MapV1Error(`${what} não está no export (valide com parseV1Export antes de mapear)`);
  return value;
}

// ---------------------------------------------------------------------------
// Mapeamento
// ---------------------------------------------------------------------------

type Account = { id: string; orgLegacyId: string };
type Candidate = { legacyId: string; orgLegacyId: string; role: Role; email: string; key: string };
type MappedStage = { row: StageRow; workflowLegacyId: string };
type MappedVisitor = { row: VisitorRow; source: V1Visitor; orgLegacyId: string; workflowLegacyId: string };
type EventStage = { id: string | null; name: string | null; position: number | null; kind: StageKind | null };

/** Transforma o export da v1 nas linhas do Sistema_Visitantes. Função pura e determinística. */
export function mapV1(data: V1Export, opts: MapV1Options): MappedData {
  const now = opts.now.toISOString();
  const w = new Warnings();
  const rows: MappedRows = {
    organizations: [],
    users: [],
    workflows: [],
    stages: [],
    visitors: [],
    notes: [],
    visitor_events: [],
  };

  // Organizações -------------------------------------------------------------
  const orgs = new Map<string, OrganizationRow>();
  for (const o of data.organizations) {
    const legacyId = legacy(o.id);
    const ref: Ref = { entity: 'organization', legacyId };
    const row: OrganizationRow = {
      id: destinationId('organizations', legacyId),
      name: w.name(ref, 'organizations.name', o.name, LIMITS.organizationName, PLACEHOLDERS.organizationName),
      legacy_id: legacyId,
      created_at: o.createdAt ?? now,
    };
    orgs.set(legacyId, row);
    rows.organizations.push(row);
  }

  // Usuários -----------------------------------------------------------------
  const involved = new Set<string>();
  for (const item of [...data.workflows, ...data.visitors, ...data.events]) {
    if (item.createdBy !== null) involved.add(legacy(item.createdBy));
  }
  /** Nome da v1 de cada pessoa do export, para os snapshots (`author_name`, `actor_name`). */
  const userNames = new Map<string, string>();
  const v1Roles = new Map<string, V1Role>();
  const byKey = new Map<string, Candidate[]>();
  for (const u of data.users) {
    const legacyId = legacy(u.id);
    const ref: Ref = { entity: 'user', legacyId };
    userNames.set(legacyId, w.name(ref, 'users.name', u.name, LIMITS.userName, PLACEHOLDERS.userName));
    v1Roles.set(legacyId, u.role);
    const role = ROLE_BY_V1[u.role];
    const orgLegacyId = legacy(u.organizationId);
    if (role === 'acolhedor' && !involved.has(legacyId)) {
      w.add(ref, 'user_not_involved', 'líder ou secretário sem workflow, card ou evento na v1: conta não criada (Req. 14.3)');
      continue;
    }
    if (!orgs.has(orgLegacyId)) {
      w.add(ref, 'user_organization_not_exported', `a organização do usuário (${orgLegacyId}) não está no export: conta não criada`);
      continue;
    }
    const email = u.email.trim();
    const key = emailKey(email);
    if (email === '' || hasNul(email) || charCount(email) > LIMITS.email || charCount(key) > LIMITS.email) {
      w.add(ref, 'user_email_unusable', `e-mail vazio, com U+0000 ou com mais de ${LIMITS.email} caracteres: conta não criada`);
      continue;
    }
    const group = byKey.get(key) ?? [];
    group.push({ legacyId, orgLegacyId, role, email, key });
    byKey.set(key, group);
  }

  const accounts = new Map<string, Account>();
  for (const group of byKey.values()) {
    const [winner, ...others] = group.toSorted(
      (a, b) => Number(a.role !== 'gestor') - Number(b.role !== 'gestor') || compareText(a.legacyId, b.legacyId),
    );
    if (winner === undefined) continue;
    const org = need(orgs, winner.orgLegacyId, 'Organização');
    const row: UserRow = {
      id: destinationId('users', winner.legacyId),
      organization_id: org.id,
      name: need(userNames, winner.legacyId, 'Usuário'),
      email: winner.email,
      email_key: winner.key,
      phone: null,
      role: winner.role,
      status: 'invited',
      password_hash: null,
      legacy_id: winner.legacyId,
      created_at: now,
      updated_at: now,
    };
    rows.users.push(row);
    accounts.set(winner.legacyId, { id: row.id, orgLegacyId: winner.orgLegacyId });
    if (!z.regexes.email.test(winner.email)) {
      w.add({ entity: 'user', legacyId: winner.legacyId }, 'user_email_invalid', 'e-mail fora do formato: conta criada, mas o convite não vai chegar');
    }
    for (const other of others) {
      const ref: Ref = { entity: 'user', legacyId: other.legacyId };
      if (other.orgLegacyId === winner.orgLegacyId) {
        accounts.set(other.legacyId, { id: row.id, orgLegacyId: winner.orgLegacyId });
        w.add(
          ref,
          'user_duplicate_email',
          `e-mail igual ao do usuário ${winner.legacyId} (sem diferenciar maiúsculas): fica a conta dele, e as referências a este usuário apontam para ela`,
        );
      } else {
        w.add(
          ref,
          'user_duplicate_email',
          `e-mail igual ao do usuário ${winner.legacyId}, da organização ${winner.orgLegacyId}: conta não criada (o e-mail é único no sistema)`,
        );
      }
    }
  }

  /** Referências a usuário sem conta na organização do registro: usuário → organização → quantidade. */
  const cleared = new Map<string, Map<string, number>>();
  const userRef = (createdBy: string | null, orgLegacyId: string): string | null => {
    if (createdBy === null) return null;
    const userLegacyId = legacy(createdBy);
    const account = accounts.get(userLegacyId);
    if (account !== undefined && account.orgLegacyId === orgLegacyId) return account.id;
    const perOrg = cleared.get(userLegacyId) ?? new Map<string, number>();
    perOrg.set(orgLegacyId, (perOrg.get(orgLegacyId) ?? 0) + 1);
    cleared.set(userLegacyId, perOrg);
    return null;
  };
  const userName = (createdBy: string | null): string | null =>
    createdBy === null ? null : need(userNames, legacy(createdBy), `Usuário ${createdBy}`);

  // Workflows ----------------------------------------------------------------
  const workflows = new Map<string, { row: WorkflowRow; orgLegacyId: string }>();
  const activeNames = new Map<string, Set<string>>();
  for (const wf of data.workflows) {
    const legacyId = legacy(wf.id);
    const ref: Ref = { entity: 'workflow', legacyId };
    const orgLegacyId = legacy(wf.organizationId);
    const org = need(orgs, orgLegacyId, `Organização ${wf.organizationId}`);
    const id = destinationId('workflows', legacyId);
    const clean = w.name(ref, 'workflows.name', wf.name, LIMITS.workflowName, PLACEHOLDERS.workflowName);
    // Só os ativos disputam o nome (UNIQUE com unique_slot = 'active'); o arquivado usa o próprio id.
    let named = fitKey(clean, LIMITS.workflowName);
    if (wf.archivedAt === null) {
      const taken = activeNames.get(org.id) ?? new Set<string>();
      activeNames.set(org.id, taken);
      const unique = uniqueName(clean, LIMITS.workflowName, taken);
      if (unique.suffix !== null) {
        w.add(ref, 'name_renamed', `nome repetido entre os workflows ativos da organização: gravado com o sufixo " (${unique.suffix})"`);
      }
      named = unique;
    }
    const row: WorkflowRow = {
      id,
      organization_id: org.id,
      name: named.name,
      name_key: named.key,
      unique_slot: wf.archivedAt === null ? 'active' : id,
      archived_at: wf.archivedAt,
      created_by: userRef(wf.createdBy, orgLegacyId),
      legacy_id: legacyId,
      created_at: wf.createdAt,
    };
    workflows.set(legacyId, { row, orgLegacyId });
    rows.workflows.push(row);
  }

  // Etapas -------------------------------------------------------------------
  const stagesByWorkflow = new Map<string, V1Export['stages']>();
  for (const s of data.stages) {
    const key = legacy(s.workflowId);
    const list = stagesByWorkflow.get(key) ?? [];
    list.push(s);
    stagesByWorkflow.set(key, list);
  }
  const stages = new Map<string, MappedStage>();
  for (const [workflowLegacyId, list] of stagesByWorkflow) {
    const workflow = need(workflows, workflowLegacyId, `Workflow ${workflowLegacyId}`).row;
    const ordered = list.toSorted(
      (a, b) => a.position - b.position || compareText(a.createdAt, b.createdAt) || compareText(legacy(a.id), legacy(b.id)),
    );
    const taken = new Set<string>();
    ordered.forEach((s, position) => {
      const legacyId = legacy(s.id);
      const ref: Ref = { entity: 'stage', legacyId };
      const clean = w.name(ref, 'stages.name', s.name, LIMITS.stageName, PLACEHOLDERS.stageName);
      const named = uniqueName(clean, LIMITS.stageName, taken);
      if (named.suffix !== null) {
        w.add(ref, 'name_renamed', `nome repetido entre as etapas do workflow: gravado com o sufixo " (${named.suffix})"`);
      }
      const row: StageRow = {
        id: destinationId('stages', legacyId),
        organization_id: workflow.organization_id,
        workflow_id: workflow.id,
        name: named.name,
        name_key: named.key,
        position,
        color: stageColor(w, ref, s.color),
        expected_days: expectedDays(w, ref, s.expectedDays),
        kind: s.kind,
        legacy_id: legacyId,
        created_at: s.createdAt,
      };
      stages.set(legacyId, { row, workflowLegacyId });
    });
  }
  // Etapas na ordem do export (por workflow e posição), como as outras listas.
  rows.stages = data.stages.map((s) => need(stages, legacy(s.id), 'Etapa').row);

  // Visitantes ---------------------------------------------------------------
  const visitors = new Map<string, MappedVisitor>();
  const groupsDropped = new Map<string, number>();
  for (const v of data.visitors) {
    const legacyId = legacy(v.id);
    const ref: Ref = { entity: 'visitor', legacyId };
    const orgLegacyId = legacy(v.organizationId);
    const org = need(orgs, orgLegacyId, `Organização ${v.organizationId}`);
    const workflowLegacyId = legacy(v.workflowId);
    const workflow = need(workflows, workflowLegacyId, `Workflow ${v.workflowId}`).row;
    const stage = need(stages, legacy(v.stageId), `Etapa ${v.stageId}`);
    if (stage.workflowLegacyId !== workflowLegacyId) throw new MapV1Error(`Visitante ${v.id}: etapa de outro workflow`);
    const creatorRole = v.createdBy === null ? undefined : v1Roles.get(legacy(v.createdBy));
    const responsibleId =
      creatorRole === 'leader' || creatorRole === 'secretary' ? userRef(v.createdBy, orgLegacyId) : null;
    const createdBy = userRef(v.createdBy, orgLegacyId);
    const { phone, phoneNote } = visitorPhone(w, ref, v.phone);
    const notesRaw = phoneNote === null ? v.notes : v.notes === null ? phoneNote : `${phoneNote}\n${v.notes}`;
    if (v.groupId !== null) groupsDropped.set(orgLegacyId, (groupsDropped.get(orgLegacyId) ?? 0) + 1);
    const row: VisitorRow = {
      id: destinationId('visitors', legacyId),
      organization_id: org.id,
      workflow_id: workflow.id,
      stage_id: stage.row.id,
      responsible_id: responsibleId,
      created_by: createdBy,
      full_name: w.name(ref, 'visitors.full_name', v.fullName, LIMITS.visitorName, PLACEHOLDERS.visitorName),
      phone,
      email: null,
      address: null,
      first_visit_date: v.firstVisitDate,
      origin: w.text(ref, 'visitors.origin', v.invitedBy, LIMITS.origin),
      notes: w.text(ref, 'visitors.notes', notesRaw, LIMITS.visitorNotes),
      stage_entered_at: v.stageEnteredAt,
      visible: true,
      import_id: null,
      legacy_id: legacyId,
      created_at: v.createdAt,
      updated_at: v.updatedAt,
    };
    visitors.set(legacyId, { row, source: v, orgLegacyId, workflowLegacyId });
    rows.visitors.push(row);
  }

  // Eventos: entrada na etapa de origem de cada movimentação ------------------
  const eventsByVisitor = new Map<string, V1Event[]>();
  for (const e of data.events) {
    const key = legacy(e.visitorId);
    const list = eventsByVisitor.get(key) ?? [];
    list.push(e);
    eventsByVisitor.set(key, list);
  }
  /** Evento `moved` → data em que o card entrou na etapa de origem. */
  const enteredFrom = new Map<string, Timestamp>();
  for (const [visitorLegacyId, list] of eventsByVisitor) {
    const visitor = need(visitors, visitorLegacyId, `Visitante ${visitorLegacyId}`);
    const ordered = list.toSorted(
      (a, b) =>
        compareText(a.createdAt, b.createdAt) || EVENT_RANK[a.type] - EVENT_RANK[b.type] || compareText(legacy(a.id), legacy(b.id)),
    );
    let entered: Timestamp | null = null;
    for (const e of ordered) {
      if (e.type === 'moved') enteredFrom.set(legacy(e.id), entered ?? visitor.source.createdAt);
      if (e.type === 'moved' || e.type === 'created') entered = e.createdAt;
    }
  }

  // Eventos: notas e histórico -----------------------------------------------
  for (const e of data.events) {
    const legacyId = legacy(e.id);
    const ref: Ref = { entity: 'event', legacyId };
    const visitor = need(visitors, legacy(e.visitorId), `Visitante ${e.visitorId}`);
    const orgId = visitor.row.organization_id;
    const actorId = userRef(e.createdBy, visitor.orgLegacyId);
    const actorName = userName(e.createdBy);

    if (e.type === 'note') {
      let body = w.text(ref, 'notes.body', e.note, LIMITS.noteBody);
      if (body === null) {
        w.add(ref, 'text_empty', `notes.body: vazio na v1, gravado como "${PLACEHOLDERS.emptyNote}"`);
        body = PLACEHOLDERS.emptyNote;
      }
      rows.notes.push({
        id: destinationId('notes', legacyId),
        organization_id: orgId,
        visitor_id: visitor.row.id,
        author_id: actorId,
        author_name: actorName ?? PLACEHOLDERS.removedUser,
        body,
        is_contact: false,
        channel: null,
        created_at: e.createdAt,
        edited_at: null,
        legacy_id: legacyId,
      });
      continue;
    }

    const stageOf = (stageId: string | null, snapshot: string | null, side: 'origem' | 'destino'): EventStage => {
      const column = side === 'origem' ? 'visitor_events.from_stage_name' : 'visitor_events.to_stage_name';
      const name = snapshot === null ? null : w.name(ref, column, snapshot, LIMITS.stageName) || null;
      if (stageId === null) return { id: null, name, position: null, kind: null };
      const stage = stages.get(legacy(stageId));
      if (stage === undefined || stage.workflowLegacyId !== visitor.workflowLegacyId) {
        const why = stage === undefined ? 'foi excluída na v1' : 'é de outro workflow';
        w.add(ref, 'event_stage_missing', `etapa de ${side} (${legacy(stageId)}) ${why}: id, posição e tipo ficam vazios, o nome do evento fica`);
        return { id: null, name, position: null, kind: null };
      }
      return { id: stage.row.id, name: name ?? stage.row.name, position: stage.row.position, kind: stage.row.kind };
    };

    const none: EventStage = { id: null, name: null, position: null, kind: null };
    const from = e.type === 'moved' ? stageOf(e.fromStageId, e.fromStageName, 'origem') : none;
    const to = e.type === 'edited' ? none : stageOf(e.toStageId, e.toStageName, 'destino');
    let status: MovementStatus | null = null;
    let fromEnteredAt: Timestamp | null = null;
    if (e.type === 'moved') {
      status = statusOf(from, to);
      if (status === null) w.add(ref, 'event_status_unknown', 'movimentação sem as posições das etapas: status vazio');
      const entered = need(enteredFrom, legacyId, `Movimentação ${e.id}`);
      if (entered > e.createdAt) {
        w.add(ref, 'event_stage_entered_unknown', 'a entrada anterior na etapa é depois da movimentação: from_stage_entered_at vazio');
      } else {
        fromEnteredAt = entered;
      }
    }
    rows.visitor_events.push({
      id: destinationId('visitor_events', legacyId),
      organization_id: orgId,
      visitor_id: visitor.row.id,
      type: e.type,
      origin: 'migracao',
      from_stage_id: from.id,
      to_stage_id: to.id,
      from_stage_name: from.name,
      to_stage_name: to.name,
      from_position: from.position,
      to_position: to.position,
      to_kind: to.kind,
      movement_status: status,
      from_stage_entered_at: fromEnteredAt,
      from_responsible_name: null,
      to_responsible_name: null,
      actor_id: actorId,
      actor_name: actorName,
      created_at: e.createdAt,
      legacy_id: legacyId,
    });
  }

  // Avisos por organização e por usuário --------------------------------------
  for (const org of rows.organizations) {
    const ref: Ref = { entity: 'organization', legacyId: org.legacy_id };
    if (!rows.users.some((u) => u.organization_id === org.id && u.role === 'gestor')) {
      w.add(ref, 'organization_without_gestor', 'nenhum coordenador virou Gestor: crie o primeiro Gestor com create-org');
    }
    const groups = groupsDropped.get(org.legacy_id) ?? 0;
    if (groups > 0) {
      w.add(ref, 'visitor_group_dropped', `${groups} visitante(s) tinham pequeno grupo na v1; o sistema novo não tem grupos e o vínculo não é copiado`);
    }
  }
  for (const userLegacyId of [...cleared.keys()].sort(compareText)) {
    const perOrg = cleared.get(userLegacyId)!;
    for (const orgLegacyId of [...perOrg.keys()].sort(compareText)) {
      w.add(
        { entity: 'user', legacyId: userLegacyId },
        'user_reference_cleared',
        `${perOrg.get(orgLegacyId)} referência(s) (Responsável, criador, autor ou ator) na organização ${orgLegacyId} ficaram vazias porque o usuário não tem conta nela; os nomes ficam no histórico`,
      );
    }
  }

  return { ...rows, counts: countRows(data, rows), warnings: w.list };
}

function stageColor(w: Warnings, ref: Ref, raw: string): Color {
  const color = raw.trim().toLowerCase();
  if ((COLORS as readonly string[]).includes(color)) return color as Color;
  w.add(ref, 'stage_color_fallback', `cor fora da paleta (${JSON.stringify(raw.slice(0, 20))}): gravada como "slate"`);
  return 'slate';
}

function expectedDays(w: Warnings, ref: Ref, days: number | null): number | null {
  if (days === null) return null;
  if (days > LIMITS.expectedDaysMax) {
    w.add(ref, 'stage_expected_days_adjusted', `prazo de ${days} dias acima do máximo: gravado como ${LIMITS.expectedDaysMax}`);
    return LIMITS.expectedDaysMax;
  }
  if (days < LIMITS.expectedDaysMin) {
    w.add(ref, 'stage_expected_days_adjusted', `prazo de ${days} dias abaixo do mínimo: etapa sem prazo`);
    return null;
  }
  return days;
}

/** Telefone só com dígitos, ou NULL com o texto original para as observações. */
function visitorPhone(w: Warnings, ref: Ref, raw: string | null): { phone: string | null; phoneNote: string | null } {
  if (raw === null) return { phone: null, phoneNote: null };
  if (hasNul(raw)) w.add(ref, 'text_nul', 'visitors.phone: U+0000 ignorado (só os dígitos contam)');
  const digits = normalizePhone(raw);
  if (isValidPhone(digits)) return { phone: digits, phoneNote: null };
  const original = raw.replaceAll('\u0000', NUL_REPLACEMENT).trim();
  if (original === '') return { phone: null, phoneNote: null };
  w.add(ref, 'visitor_phone_moved_to_notes', `telefone com ${digits.length} dígito(s), fora de 10 a 13: gravado nas observações`);
  return { phone: null, phoneNote: `${PHONE_NOTE_PREFIX}${original}` };
}

/** Status da movimentação pelas etapas atuais. Destino concluído ou encerrado decide sem posições. */
function statusOf(from: EventStage, to: EventStage): MovementStatus | null {
  if (to.position === null || to.kind === null) return null;
  const target = { position: to.position, kind: to.kind };
  // movementStatus dá precedência ao tipo do destino, então a origem não importa nesses casos.
  if (to.kind !== 'open') return movementStatus(target, target);
  if (from.position === null) return null;
  return movementStatus({ position: from.position }, target);
}

function countRows(data: V1Export, rows: MappedRows): MappingCounts {
  const sourceEvents = (type: V1Event['type']) => data.events.filter((e) => e.type === type).length;
  const mappedEvents = (type: VisitorEventRow['type']) => rows.visitor_events.filter((e) => e.type === type).length;
  return {
    organizations: { source: data.organizations.length, mapped: rows.organizations.length },
    users: {
      source: data.users.length,
      mapped: rows.users.length,
      gestor: rows.users.filter((u) => u.role === 'gestor').length,
      acolhedor: rows.users.filter((u) => u.role === 'acolhedor').length,
    },
    workflows: {
      source: data.workflows.length,
      mapped: rows.workflows.length,
      archived: rows.workflows.filter((wf) => wf.archived_at !== null).length,
    },
    stages: { source: data.stages.length, mapped: rows.stages.length },
    visitors: { source: data.visitors.length, mapped: rows.visitors.length },
    notes: { source: sourceEvents('note'), mapped: rows.notes.length },
    visitor_events: {
      source: data.events.length - sourceEvents('note'),
      mapped: rows.visitor_events.length,
      byType: {
        created: { source: sourceEvents('created'), mapped: mappedEvents('created') },
        moved: { source: sourceEvents('moved'), mapped: mappedEvents('moved') },
        edited: { source: sourceEvents('edited'), mapped: mappedEvents('edited') },
      },
    },
  };
}
