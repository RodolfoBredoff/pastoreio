-- DML nas tabelas de domínio. schema_migrations fica de fora: só o admin mexe nela.
-- Toda tabela nova precisa de uma migration de GRANT própria (o DSQL roda um DDL por transação).
GRANT SELECT, INSERT, UPDATE, DELETE ON
  users, auth_tokens, sessions, login_throttle, workflows, stages, tags,
  visitors, visitor_tags, notes, visitor_events, imports
TO app_user;
