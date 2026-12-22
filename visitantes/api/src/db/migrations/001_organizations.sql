CREATE TABLE IF NOT EXISTS organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(120) NOT NULL,
  legacy_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
