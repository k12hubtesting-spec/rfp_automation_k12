ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "hide_past_due" boolean NOT NULL DEFAULT true;
ALTER TABLE "schools" ADD COLUMN IF NOT EXISTS "last_content_snapshot" text NOT NULL DEFAULT '';
