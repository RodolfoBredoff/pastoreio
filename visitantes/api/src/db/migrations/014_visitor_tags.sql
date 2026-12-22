CREATE TABLE IF NOT EXISTS visitor_tags (
  visitor_id uuid NOT NULL,
  tag_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  PRIMARY KEY (visitor_id, tag_id)
);
