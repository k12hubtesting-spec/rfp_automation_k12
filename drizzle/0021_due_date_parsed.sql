ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "due_date_parsed" text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS "rfp_changes_due_date_parsed_idx" ON "rfp_changes" ("due_date_parsed");
