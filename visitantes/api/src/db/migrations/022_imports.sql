CREATE TABLE IF NOT EXISTS imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  stage_id uuid NOT NULL,
  created_by uuid NOT NULL,
  status varchar(10) NOT NULL CHECK (status IN ('running', 'committed', 'failed')),
  total_rows int NOT NULL,
  created_count int NOT NULL DEFAULT 0,
  skipped jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
