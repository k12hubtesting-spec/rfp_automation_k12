ALTER TABLE rfp_changes
  ADD COLUMN IF NOT EXISTS pipeline_version text NOT NULL DEFAULT '';
