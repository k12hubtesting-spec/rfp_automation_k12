ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "is_baseline" boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "rfps_is_baseline_idx" ON "rfps" ("is_baseline");
