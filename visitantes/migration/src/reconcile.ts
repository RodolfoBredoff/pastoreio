// Reconciliação do mapeamento com o que já existe no destino (Ferramenta_Migração, tarefa 21.4).
//
// map-v1.ts não olha o banco: gera uma Organização nova por organização da v1 e ids determinísticos.
// O `INSERT ... ON CONFLICT (legacy_id) DO NOTHING` do run.ts não cobre as situações abaixo, que
// fariam a gravação parar no meio com 23505 ou com FK quebrada. Esta função pura decide o que fazer
// com elas antes de gravar, a partir de um retrato do destino (`ExistingState`, lido por run.ts):
//
// 1. Organização de destino (`--target-org`, `targetOrgs`): a organização da v1 é gravada numa
//    Organização que já existe (por exemplo, a criada com create-org na tarefa 20.2), em vez de criar
//    outra. A linha de destino fica com o nome e a data que já tinha e recebe o `legacy_id` da v1
//    (só se estiver vazio), então as execuções seguintes a encontram sem precisar da opção.
//    Recusado (conflito): organização de destino que não existe ou que já recebeu outra organização
//    da v1; organização da v1 que não está no export; duas organizações da v1 para o mesmo destino.
// 2. Organização já migrada (há linha com o mesmo `legacy_id`): as referências usam o id que está no
//    banco, com ou sem `--target-org` (se vier, tem de ser o mesmo id; senão é conflito).
// 3. Usuários (`users.email_key` é único no sistema inteiro):
//    - já migrado (mesmo `legacy_id`): as referências usam o id do banco; em outra organização é
//      conflito;
//    - e-mail já cadastrado na organização de destino: o usuário existente é reaproveitado. A conta
//      mapeada não é criada, as referências (Responsável, criador, autor, ator) apontam para ele, e
//      nome, perfil, situação e senha dele ficam como estão. Ele recebe o `legacy_id` se não tiver;
//    - e-mail já cadastrado em outra organização: conflito. run.ts recusa a execução inteira (sai com
//      1 sem gravar nada). A mensagem mostra os ids, nunca o e-mail.
// 4. Workflow ativo com o mesmo nome na organização de destino (UNIQUE (organization_id, name_key,
//    unique_slot)): o workflow migrado ganha o sufixo " (2)", " (3)"... pela mesma regra de map-v1
//    (`uniqueName`), com aviso `name_renamed`. Só vale para workflow que ainda não está no destino.
//
// As outras tabelas (workflows, etapas, visitantes, notas, eventos) só recebem `legacy_id` por esta
// ferramenta, sempre com o id determinístico de map-v1, então não precisam de troca de id.
//
// Saída: as linhas a inserir com as referências trocadas, as linhas existentes que recebem
// `legacy_id` (`links`), os ids que têm de existir no destino depois da gravação (`expected`, usado
// no relatório), as resoluções, os avisos e os conflitos. Avisos e conflitos não têm nome, e-mail,
// telefone nem texto: só ids e códigos.
import { LIMITS } from '@visitantes/shared/validation';
import { uniqueName, type MappedData, type MappedRows, type MappedTable, type WarningEntity } from './map-v1.ts';

/** Organização da v1 (`legacy_id`) → Organização de destino (`organizations.id`). */
export type TargetOrgs = ReadonlyMap<string, string>;

/** Linhas de `organizations` com id entre os candidatos ou `legacy_id` entre os do export. */
export interface ExistingOrganization {
  id: string;
  legacy_id: string | null;
}

/** Linhas de `users` com `email_key` ou `legacy_id` entre os do mapeamento. */
export interface ExistingUser {
  id: string;
  organization_id: string;
  email_key: string;
  legacy_id: string | null;
}

/** Workflows ativos (`unique_slot = 'active'`) das organizações candidatas. */
export interface ExistingActiveWorkflow {
  organization_id: string;
  name_key: string;
}

/** Tabelas em que o id de destino é sempre o determinístico de map-v1. */
export const PLAIN_TABLES = ['workflows', 'stages', 'visitors', 'notes', 'visitor_events'] as const;
export type PlainTable = (typeof PLAIN_TABLES)[number];

/** Retrato do destino lido antes de gravar. */
export interface ExistingState {
  organizations: readonly ExistingOrganization[];
  users: readonly ExistingUser[];
  activeWorkflows: readonly ExistingActiveWorkflow[];
  /** `legacy_id` do mapeamento que já estão no destino, por tabela */
  present: Readonly<Record<PlainTable, ReadonlySet<string>>>;
}

export type ReconcileOptions = {
  targetOrgs?: TargetOrgs;
};

/** Linha existente que recebe o `legacy_id` (UPDATE só onde ele é NULL). */
export interface Link {
  id: string;
  legacy_id: string;
}

export type OrganizationResolution = {
  legacyId: string;
  /** Id de destino */
  id: string;
  /** `new`: criada agora; `migrated`: já tinha este `legacy_id`; `target`: existente, por `--target-org` */
  how: 'new' | 'migrated' | 'target';
};

export type UserResolution = {
  legacyId: string;
  id: string;
  /** `new`: criado agora; `migrated`: já tinha este `legacy_id`; `reused`: mesmo e-mail na organização */
  how: 'new' | 'migrated' | 'reused';
};

export type ReconcileWarningCode =
  /** A organização da v1 vai para uma Organização que já existia (`--target-org`). */
  | 'organization_adopted'
  /** Usuário existente com o mesmo e-mail na organização de destino foi reaproveitado. */
  | 'user_reused'
  /** Workflow ativo com o mesmo nome na organização de destino: ganhou sufixo. */
  | 'name_renamed';

export interface ReconcileWarning {
  entity: WarningEntity;
  legacyId: string;
  code: ReconcileWarningCode;
  message: string;
}

export type ReconcileConflictCode =
  | 'target_org_unknown'
  | 'target_org_repeated'
  | 'target_org_not_found'
  | 'target_org_linked'
  | 'organization_migrated_elsewhere'
  | 'user_migrated_elsewhere'
  | 'email_in_other_org';

export interface ReconcileConflict {
  code: ReconcileConflictCode;
  /** Id da v1 (organização ou usuário) */
  legacyId: string;
  message: string;
}

export interface Reconciliation {
  /**
   * Linhas a inserir, com `organization_id` e as referências a usuário já trocadas pelos ids de
   * destino. `organizations` e `users` só têm as linhas novas (sem as existentes reaproveitadas).
   */
  rows: MappedRows;
  /** Linhas existentes que recebem o `legacy_id` da v1 */
  links: { organizations: Link[]; users: Link[] };
  /** Ids (distintos) que têm de existir no destino depois da gravação, por tabela */
  expected: Record<MappedTable, string[]>;
  /** Organizações de destino (distintas) */
  organizationIds: string[];
  /** Linhas do mapeamento que já estavam no destino no momento do retrato */
  alreadyPresent: Record<MappedTable, number>;
  organizations: OrganizationResolution[];
  users: UserResolution[];
  warnings: ReconcileWarning[];
  /** Se não estiver vazia, nada pode ser gravado */
  conflicts: ReconcileConflict[];
}

function distinct(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/** Aplica o retrato do destino ao mapeamento. Função pura: não altera `mapped` nem `existing`. */
export function reconcileWithExisting(
  mapped: MappedData,
  existing: ExistingState,
  options: ReconcileOptions = {},
): Reconciliation {
  const targets = options.targetOrgs ?? new Map<string, string>();
  const conflicts: ReconcileConflict[] = [];
  const warnings: ReconcileWarning[] = [];
  const conflict = (code: ReconcileConflictCode, legacyId: string, message: string) => {
    conflicts.push({ code, legacyId, message });
  };
  const warn = (entity: WarningEntity, legacyId: string, code: ReconcileWarningCode, message: string) => {
    warnings.push({ entity, legacyId, code, message });
  };

  // --target-org ---------------------------------------------------------------
  const exportedOrgs = new Set(mapped.organizations.map((o) => o.legacy_id));
  const v1ByTarget = new Map<string, string>();
  for (const [v1, dest] of targets) {
    if (!exportedOrgs.has(v1)) conflict('target_org_unknown', v1, `--target-org: a organização ${v1} da v1 não está no export`);
    const other = v1ByTarget.get(dest);
    if (other !== undefined) {
      conflict('target_org_repeated', v1, `--target-org: as organizações ${other} e ${v1} da v1 apontam para o mesmo destino (${dest})`);
    }
    v1ByTarget.set(dest, v1);
  }

  // Organizações ---------------------------------------------------------------
  const orgsById = new Map(existing.organizations.map((o) => [o.id, o]));
  const orgsByLegacy = new Map<string, ExistingOrganization>();
  for (const o of existing.organizations) if (o.legacy_id !== null) orgsByLegacy.set(o.legacy_id, o);

  const rows: MappedRows = { organizations: [], users: [], workflows: [], stages: [], visitors: [], notes: [], visitor_events: [] };
  const links: Reconciliation['links'] = { organizations: [], users: [] };
  const organizations: OrganizationResolution[] = [];
  /** id mapeado → id de destino */
  const orgId = new Map<string, string>();
  const orgLegacyByMappedId = new Map(mapped.organizations.map((o) => [o.id, o.legacy_id]));

  for (const org of mapped.organizations) {
    const legacyId = org.legacy_id;
    const target = targets.get(legacyId);
    const migrated = orgsByLegacy.get(legacyId);
    let resolved: OrganizationResolution | undefined;
    if (migrated !== undefined) {
      if (target !== undefined && target !== migrated.id) {
        conflict(
          'organization_migrated_elsewhere',
          legacyId,
          `a organização da v1 já foi migrada para a organização ${migrated.id}, mas --target-org pede ${target}`,
        );
      } else {
        resolved = { legacyId, id: migrated.id, how: 'migrated' };
      }
    } else if (target !== undefined) {
      const dest = orgsById.get(target);
      if (dest === undefined) {
        conflict('target_org_not_found', legacyId, `--target-org: a organização de destino ${target} não existe`);
      } else if (dest.legacy_id !== null) {
        conflict(
          'target_org_linked',
          legacyId,
          `--target-org: a organização de destino ${target} já recebeu a organização ${dest.legacy_id} da v1`,
        );
      } else {
        resolved = { legacyId, id: dest.id, how: 'target' };
        links.organizations.push({ id: dest.id, legacy_id: legacyId });
        warn(
          'organization',
          legacyId,
          'organization_adopted',
          `gravada na organização existente ${dest.id} (--target-org), que fica com o nome e a data que já tinha`,
        );
      }
    } else {
      resolved = { legacyId, id: org.id, how: 'new' };
      rows.organizations.push(org);
    }
    if (resolved !== undefined) {
      organizations.push(resolved);
      orgId.set(org.id, resolved.id);
    }
  }

  // Usuários -------------------------------------------------------------------
  const usersByLegacy = new Map<string, ExistingUser>();
  for (const u of existing.users) if (u.legacy_id !== null) usersByLegacy.set(u.legacy_id, u);
  const usersByKey = new Map(existing.users.map((u) => [u.email_key, u]));
  const users: UserResolution[] = [];
  /** id mapeado → id de destino */
  const userId = new Map<string, string>();

  for (const user of mapped.users) {
    const dest = orgId.get(user.organization_id);
    // Organização em conflito: a execução já vai ser recusada.
    if (dest === undefined) continue;
    const legacyId = user.legacy_id;
    const resolve = (id: string, how: UserResolution['how']) => {
      users.push({ legacyId, id, how });
      userId.set(user.id, id);
    };
    const migrated = usersByLegacy.get(legacyId);
    if (migrated !== undefined) {
      if (migrated.organization_id !== dest) {
        conflict(
          'user_migrated_elsewhere',
          legacyId,
          `o usuário da v1 já foi migrado como ${migrated.id}, na organização ${migrated.organization_id}, e não na ${dest}`,
        );
      } else {
        resolve(migrated.id, 'migrated');
      }
      continue;
    }
    const same = usersByKey.get(user.email_key);
    if (same !== undefined) {
      if (same.organization_id !== dest) {
        const v1Org = orgLegacyByMappedId.get(user.organization_id) ?? '?';
        conflict(
          'email_in_other_org',
          legacyId,
          `o e-mail do usuário da v1 já está cadastrado no usuário ${same.id}, da organização ${same.organization_id}, ` +
            `e o e-mail é único no sistema. Se essa é a organização de destino, use --target-org ${v1Org}=${same.organization_id}`,
        );
      } else {
        resolve(same.id, 'reused');
        if (same.legacy_id === null) links.users.push({ id: same.id, legacy_id: legacyId });
        warn(
          'user',
          legacyId,
          'user_reused',
          `e-mail já cadastrado na organização de destino: as referências apontam para o usuário ${same.id}, ` +
            'que fica com o nome, o perfil e a situação que já tinha',
        );
      }
      continue;
    }
    resolve(user.id, 'new');
    rows.users.push({ ...user, organization_id: dest });
  }

  // Referências ------------------------------------------------------------------
  const org = (id: string) => orgId.get(id) ?? id;
  const ref = (id: string | null) => (id === null ? null : (userId.get(id) ?? id));
  rows.workflows = mapped.workflows.map((w) => ({ ...w, organization_id: org(w.organization_id), created_by: ref(w.created_by) }));
  rows.stages = mapped.stages.map((s) => ({ ...s, organization_id: org(s.organization_id) }));
  rows.visitors = mapped.visitors.map((v) => ({
    ...v,
    organization_id: org(v.organization_id),
    responsible_id: ref(v.responsible_id),
    created_by: ref(v.created_by),
  }));
  rows.notes = mapped.notes.map((n) => ({ ...n, organization_id: org(n.organization_id), author_id: ref(n.author_id) }));
  rows.visitor_events = mapped.visitor_events.map((e) => ({ ...e, organization_id: org(e.organization_id), actor_id: ref(e.actor_id) }));

  // Nomes de workflows ativos ------------------------------------------------------
  const inDb = new Map<string, Set<string>>();
  const taken = new Map<string, Set<string>>();
  const keysOf = (map: Map<string, Set<string>>, orgKey: string) => {
    let set = map.get(orgKey);
    if (set === undefined) {
      set = new Set<string>();
      map.set(orgKey, set);
    }
    return set;
  };
  for (const w of existing.activeWorkflows) {
    keysOf(inDb, w.organization_id).add(w.name_key);
    keysOf(taken, w.organization_id).add(w.name_key);
  }
  const toInsert = rows.workflows.filter((w) => w.unique_slot === 'active' && !existing.present.workflows.has(w.legacy_id));
  for (const w of toInsert) keysOf(taken, w.organization_id).add(w.name_key);
  for (const w of toInsert) {
    if (!inDb.get(w.organization_id)?.has(w.name_key)) continue;
    const named = uniqueName(w.name, LIMITS.workflowName, keysOf(taken, w.organization_id));
    w.name = named.name;
    w.name_key = named.key;
    warn(
      'workflow',
      w.legacy_id,
      'name_renamed',
      `já existe workflow ativo com este nome na organização de destino: gravado com o sufixo " (${named.suffix ?? 2})"`,
    );
  }

  // Resumo -------------------------------------------------------------------------
  const presentIn = (table: PlainTable) => rows[table].filter((r) => existing.present[table].has(r.legacy_id)).length;
  return {
    rows,
    links,
    expected: {
      organizations: distinct(organizations.map((o) => o.id)),
      users: distinct(users.map((u) => u.id)),
      workflows: rows.workflows.map((r) => r.id),
      stages: rows.stages.map((r) => r.id),
      visitors: rows.visitors.map((r) => r.id),
      notes: rows.notes.map((r) => r.id),
      visitor_events: rows.visitor_events.map((r) => r.id),
    },
    organizationIds: distinct(organizations.map((o) => o.id)),
    alreadyPresent: {
      organizations: organizations.filter((o) => o.how === 'migrated').length,
      users: users.filter((u) => u.how === 'migrated').length,
      workflows: presentIn('workflows'),
      stages: presentIn('stages'),
      visitors: presentIn('visitors'),
      notes: presentIn('notes'),
      visitor_events: presentIn('visitor_events'),
    },
    organizations,
    users,
    warnings,
    conflicts,
  };
}
