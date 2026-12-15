ALTER TABLE webhook_events
  ADD COLUMN IF NOT EXISTS classification_attempts integer NOT NULL DEFAULT 0;
