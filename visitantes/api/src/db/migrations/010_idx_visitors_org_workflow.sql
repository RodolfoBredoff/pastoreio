CREATE INDEX ASYNC IF NOT EXISTS idx_visitors_org_workflow ON visitors (organization_id, workflow_id, stage_id);
