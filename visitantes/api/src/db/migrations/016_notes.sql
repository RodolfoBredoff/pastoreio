CREATE TABLE IF NOT EXISTS notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  visitor_id uuid NOT NULL,
  author_id uuid,
  author_name varchar(120) NOT NULL,
  body varchar(2000) NOT NULL,
  is_contact boolean NOT NULL DEFAULT false,
  channel varchar(10) CHECK (channel IN ('whatsapp', 'ligacao', 'presencial', 'outro')),
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  legacy_id uuid UNIQUE
);
