CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name varchar(120) NOT NULL,
  email varchar(254) NOT NULL,
  email_key varchar(254) NOT NULL UNIQUE,
  phone varchar(13),
  role varchar(10) NOT NULL CHECK (role IN ('gestor', 'acolhedor')),
  status varchar(12) NOT NULL CHECK (status IN ('invited', 'active', 'deactivated')),
  password_hash varchar(200),
  legacy_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
