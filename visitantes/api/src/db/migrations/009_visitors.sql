-- visible = false enquanto a importação não é publicada (Req. 12.14).
CREATE TABLE IF NOT EXISTS visitors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  workflow_id uuid NOT NULL REFERENCES workflows(id),
  stage_id uuid NOT NULL REFERENCES stages(id),
  responsible_id uuid,
  created_by uuid,
  full_name varchar(255) NOT NULL,
  phone varchar(13),
  email varchar(254),
  address varchar(300),
  first_visit_date date NOT NULL,
  origin varchar(255),
  notes varchar(2000),
  stage_entered_at timestamptz NOT NULL DEFAULT now(),
  visible boolean NOT NULL DEFAULT true,
  import_id uuid,
  legacy_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
