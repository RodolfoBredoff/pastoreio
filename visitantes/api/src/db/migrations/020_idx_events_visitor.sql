CREATE INDEX ASYNC IF NOT EXISTS idx_events_visitor ON visitor_events (visitor_id, created_at);
