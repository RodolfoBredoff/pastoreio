CREATE TABLE IF NOT EXISTS tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name varchar(40) NOT NULL,
  name_key varchar(40) NOT NULL,
  color varchar(10) NOT NULL,
  UNIQUE (organization_id, name_key)
);
