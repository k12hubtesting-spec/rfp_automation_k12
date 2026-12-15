ALTER TABLE pagecrawl_connections
  ADD COLUMN IF NOT EXISTS webhook_secret_updated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS webhook_attempts (
  id SERIAL PRIMARY KEY,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  connection_id INTEGER REFERENCES pagecrawl_connections(id) ON DELETE SET NULL,
  route TEXT NOT NULL,
  result TEXT NOT NULL,
  http_status INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS webhook_attempts_attempted_at_idx ON webhook_attempts (attempted_at DESC);
CREATE INDEX IF NOT EXISTS webhook_attempts_result_idx ON webhook_attempts (result);
