ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "dedupe_signature" text;
CREATE UNIQUE INDEX IF NOT EXISTS "rfp_changes_dedupe_sig_idx" ON "rfp_changes" ("dedupe_signature");

ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "education_level" text NOT NULL DEFAULT 'other';
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "education_level" text NOT NULL DEFAULT 'other';
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "education_level" text NOT NULL DEFAULT 'k12';
