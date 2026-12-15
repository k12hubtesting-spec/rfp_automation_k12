ALTER TABLE worker_control
  ADD COLUMN IF NOT EXISTS model_quotas jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE rfp_changes
  ADD COLUMN IF NOT EXISTS classifier_model text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS needs_reclassify boolean NOT NULL DEFAULT false;

UPDATE rfp_changes
SET classifier_model = 'gemini-3.5-flash-lite'
WHERE classifier_model = ''
  AND source_key = 'pagecrawl'
  AND change_type != 'not_relevant';
