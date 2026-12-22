-- Export da v1 do módulo Visitantes do Pastoreio (Ferramenta_Migração, tarefa 21.1, Req. 14.8).
--
-- Lido por export-v1.sh, que o envia ao psql dentro do container do Postgres da EC2:
--   psql -X -q -At -v ON_ERROR_STOP=1  (sem psqlrc, sem mensagens de status, só o valor)
-- A saída é UMA linha: o documento JSON descrito em v1-export.ts.
--
-- Garantias:
-- - Tudo roda numa única transação REPEATABLE READ READ ONLY: o snapshot é o mesmo em todas as
--   consultas (as contagens batem com as listas) e o Postgres recusa qualquer escrita (25006).
-- - Nenhum parâmetro, nenhuma função criada, nenhuma tabela temporária: só SELECT.
-- - Só as colunas que a migração usa. Nada de users.password_hash, sessões, telefones de líderes
--   ou dados de outros módulos do Pastoreio.
-- - O JSON é montado pelo próprio Postgres (json_build_object/json_agg): tipos e escapes exatos.
-- - Datas e horas em ISO 8601 UTC com microssegundos (AAAA-MM-DDTHH:MM:SS.ffffffZ), sem depender
--   do TimeZone da sessão; datas sem hora em AAAA-MM-DD. Listas em ordem estável.
--
-- Tabelas lidas (db/migrations do Pastoreio):
--   organizations (001), leaders (001, role em 005/006),
--   visitor_workflows, visitor_workflow_stages, visitor_workflow_cards,
--   visitor_workflow_card_events (037)
--
-- Escopo:
-- - organizations: as que têm workflow ou card da v1.
-- - leaders: todo coordenador dessas organizações (vira Gestor, Req. 14.3) e todo líder,
--   secretário ou coordenador que criou um workflow, card ou evento da v1 (created_by).
-- - workflows (inclusive arquivados), etapas, cards e eventos: todos.
--
-- Este arquivo não pode ter meta-comandos do psql (\set etc.): o teste o executa no PGlite.

SET client_encoding = 'UTF8';

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

-- Não segurar o app: desiste se uma migration estiver com lock exclusivo, e limita a duração.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

WITH
v1_orgs AS (
  SELECT o.id, o.name, o.created_at
  FROM organizations o
  WHERE o.id IN (SELECT organization_id FROM visitor_workflows
                 UNION
                 SELECT organization_id FROM visitor_workflow_cards)
),
v1_actor_ids AS (
  SELECT created_by AS id FROM visitor_workflows WHERE created_by IS NOT NULL
  UNION
  SELECT created_by FROM visitor_workflow_cards WHERE created_by IS NOT NULL
  UNION
  SELECT created_by FROM visitor_workflow_card_events WHERE created_by IS NOT NULL
),
v1_users AS (
  SELECT l.id, l.organization_id, l.full_name, l.email, l.role
  FROM leaders l
  WHERE l.id IN (SELECT id FROM v1_actor_ids)
     OR (l.role = 'coordinator' AND l.organization_id IN (SELECT id FROM v1_orgs))
)
SELECT json_build_object(
  'schemaVersion', 1,
  'exportedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'source', json_build_object(
    'system', 'pastoreio',
    'database', current_database(),
    'serverVersion', current_setting('server_version'),
    'transactionReadOnly', current_setting('transaction_read_only') = 'on',
    'transactionIsolation', current_setting('transaction_isolation')
  ),
  'counts', json_build_object(
    'organizations', (SELECT count(*) FROM v1_orgs),
    'users', (SELECT count(*) FROM v1_users),
    'workflows', (SELECT count(*) FROM visitor_workflows),
    'stages', (SELECT count(*) FROM visitor_workflow_stages),
    'visitors', (SELECT count(*) FROM visitor_workflow_cards),
    'events', (SELECT count(*) FROM visitor_workflow_card_events),
    'usersByRole', (
      SELECT json_build_object(
        'coordinator', count(*) FILTER (WHERE role = 'coordinator'),
        'leader', count(*) FILTER (WHERE role = 'leader'),
        'secretary', count(*) FILTER (WHERE role = 'secretary'))
      FROM v1_users),
    'eventsByType', (
      SELECT json_build_object(
        'created', count(*) FILTER (WHERE type = 'created'),
        'moved', count(*) FILTER (WHERE type = 'moved'),
        'note', count(*) FILTER (WHERE type = 'note'),
        'edited', count(*) FILTER (WHERE type = 'edited'))
      FROM visitor_workflow_card_events)
  ),
  'organizations', (
    SELECT COALESCE(json_agg(json_build_object(
      'id', o.id,
      'name', o.name,
      'createdAt', to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) ORDER BY o.created_at, o.id), '[]'::json)
    FROM v1_orgs o),
  'users', (
    SELECT COALESCE(json_agg(json_build_object(
      'id', u.id,
      'organizationId', u.organization_id,
      'name', u.full_name,
      'email', u.email,
      'role', u.role
    ) ORDER BY u.organization_id, u.id), '[]'::json)
    FROM v1_users u),
  'workflows', (
    SELECT COALESCE(json_agg(json_build_object(
      'id', w.id,
      'organizationId', w.organization_id,
      'name', w.name,
      'archivedAt', to_char(w.archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'createdBy', w.created_by,
      'createdAt', to_char(w.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) ORDER BY w.created_at, w.id), '[]'::json)
    FROM visitor_workflows w),
  'stages', (
    SELECT COALESCE(json_agg(json_build_object(
      'id', s.id,
      'workflowId', s.workflow_id,
      'name', s.name,
      'position', s.position,
      'color', s.color,
      'expectedDays', s.expected_days,
      'kind', s.kind,
      'createdAt', to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) ORDER BY s.workflow_id, s.position, s.created_at, s.id), '[]'::json)
    FROM visitor_workflow_stages s),
  'visitors', (
    SELECT COALESCE(json_agg(json_build_object(
      'id', c.id,
      'organizationId', c.organization_id,
      'workflowId', c.workflow_id,
      'stageId', c.stage_id,
      'groupId', c.group_id,
      'fullName', c.full_name,
      'phone', c.phone,
      'firstVisitDate', to_char(c.first_visit_date, 'YYYY-MM-DD'),
      'invitedBy', c.invited_by,
      'notes', c.notes,
      'stageEnteredAt', to_char(c.stage_entered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'createdBy', c.created_by,
      'createdAt', to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'updatedAt', to_char(c.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) ORDER BY c.created_at, c.id), '[]'::json)
    FROM visitor_workflow_cards c),
  'events', (
    SELECT COALESCE(json_agg(json_build_object(
      'id', e.id,
      'visitorId', e.card_id,
      'type', e.type,
      'fromStageId', e.from_stage_id,
      'toStageId', e.to_stage_id,
      'fromStageName', e.from_stage_name,
      'toStageName', e.to_stage_name,
      'note', e.note,
      'createdBy', e.created_by,
      'createdAt', to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ) ORDER BY e.created_at, e.id), '[]'::json)
    FROM visitor_workflow_card_events e)
)::text AS export;

COMMIT;
