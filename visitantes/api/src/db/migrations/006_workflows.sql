-- unique_slot: 'active' enquanto ativo; recebe o próprio id ao arquivar.
-- Assim o nome é único só entre os workflows ativos da Organização (Req. 5.3).
CREATE TABLE IF NOT EXISTS workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name varchar(100) NOT NULL,
  name_key varchar(100) NOT NULL,
  unique_slot varchar(40) NOT NULL DEFAULT 'active',
  archived_at timestamptz,
  created_by uuid,
  legacy_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name_key, unique_slot)
);
