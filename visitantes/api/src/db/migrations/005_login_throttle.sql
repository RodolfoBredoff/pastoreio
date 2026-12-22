CREATE TABLE IF NOT EXISTS login_throttle (
  email_key varchar(254) PRIMARY KEY,
  failures jsonb NOT NULL DEFAULT '[]',
  blocked_until timestamptz
);
