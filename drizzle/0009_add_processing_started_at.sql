ALTER TABLE webhook_events
  ADD COLUMN IF NOT EXISTS processing_started_at timestamptz;
