ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "is_important" boolean DEFAULT false NOT NULL;
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "tags" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "rfp_details" jsonb DEFAULT '{}'::jsonb NOT NULL;
CREATE INDEX IF NOT EXISTS "rfp_changes_is_important_idx" ON "rfp_changes" ("is_important");
