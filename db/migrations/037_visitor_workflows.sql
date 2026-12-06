-- Migration 037: módulo Visitantes (workflow estilo kanban, customizável por organização)
-- Migration aditiva: só cria tabelas novas, não altera dados existentes.

CREATE TABLE IF NOT EXISTS visitor_workflows (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  archived_at TIMESTAMP WITH TIME ZONE,
  created_by UUID REFERENCES leaders(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_visitor_workflows_org_name
  ON visitor_workflows(organization_id, lower(name)) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS visitor_workflow_stages (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  workflow_id UUID NOT NULL REFERENCES visitor_workflows(id) ON DELETE CASCADE,
  name VARCHAR(60) NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  color VARCHAR(20) NOT NULL DEFAULT 'slate',
  expected_days INTEGER CHECK (expected_days IS NULL OR expected_days > 0),
  kind VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (kind IN ('open', 'done', 'dropped')),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_visitor_stages_workflow_name
  ON visitor_workflow_stages(workflow_id, lower(name));
CREATE INDEX IF NOT EXISTS idx_visitor_stages_workflow
  ON visitor_workflow_stages(workflow_id, position);

CREATE TABLE IF NOT EXISTS visitor_workflow_cards (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  workflow_id UUID NOT NULL REFERENCES visitor_workflows(id) ON DELETE CASCADE,
  stage_id UUID NOT NULL REFERENCES visitor_workflow_stages(id),
  group_id UUID REFERENCES groups(id) ON DELETE SET NULL,
  full_name VARCHAR(255) NOT NULL,
  phone VARCHAR(20),
  first_visit_date DATE NOT NULL DEFAULT CURRENT_DATE,
  invited_by VARCHAR(255),
  notes TEXT,
  stage_entered_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  created_by UUID REFERENCES leaders(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_visitor_cards_workflow_stage
  ON visitor_workflow_cards(workflow_id, stage_id);
CREATE INDEX IF NOT EXISTS idx_visitor_cards_org_group
  ON visitor_workflow_cards(organization_id, group_id);

CREATE TABLE IF NOT EXISTS visitor_workflow_card_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  card_id UUID NOT NULL REFERENCES visitor_workflow_cards(id) ON DELETE CASCADE,
  type VARCHAR(10) NOT NULL CHECK (type IN ('created', 'moved', 'note', 'edited')),
  from_stage_id UUID,
  to_stage_id UUID,
  from_stage_name VARCHAR(60),
  to_stage_name VARCHAR(60),
  note TEXT,
  created_by UUID REFERENCES leaders(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_visitor_card_events_card
  ON visitor_workflow_card_events(card_id, created_at);

COMMENT ON TABLE visitor_workflows IS 'Workflows (kanban) de acompanhamento de visitantes, por organização';
COMMENT ON TABLE visitor_workflow_stages IS 'Etapas (colunas) de um workflow; kind: open | done | dropped';
COMMENT ON TABLE visitor_workflow_cards IS 'Visitantes acompanhados em um workflow';
COMMENT ON TABLE visitor_workflow_card_events IS 'Histórico de um card (criação, movimentações, notas, edições)';
