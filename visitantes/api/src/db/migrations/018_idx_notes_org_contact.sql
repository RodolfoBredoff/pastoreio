CREATE INDEX ASYNC IF NOT EXISTS idx_notes_org_contact ON notes (organization_id, is_contact, created_at);
