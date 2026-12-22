CREATE INDEX ASYNC IF NOT EXISTS idx_events_org_type_date ON visitor_events (organization_id, type, created_at);
