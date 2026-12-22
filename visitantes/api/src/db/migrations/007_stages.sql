CREATE TABLE IF NOT EXISTS stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  workflow_id uuid NOT NULL REFERENCES workflows(id),
  name varchar(60) NOT NULL,
  name_key varchar(60) NOT NULL,
  position int NOT NULL,
  color varchar(10) NOT NULL DEFAULT 'slate',
  expected_days int CHECK (expected_days BETWEEN 1 AND 365),
  kind varchar(8) NOT NULL CHECK (kind IN ('open', 'done', 'dropped')),
  legacy_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, name_key)
);
