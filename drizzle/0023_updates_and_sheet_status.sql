ALTER TABLE "assignment_settings"
  ADD COLUMN IF NOT EXISTS "sheet_schema_version" integer NOT NULL DEFAULT 2;

ALTER TABLE "rfp_assignments"
  ADD COLUMN IF NOT EXISTS "assignment_kind" text NOT NULL DEFAULT 'initial',
  ADD COLUMN IF NOT EXISTS "sheet_status_text" text NOT NULL DEFAULT 'New';

-- Replace the single active-identity unique index with two partial unique indexes:
-- 1) At most one active initial assignment per canonical RFP identity
-- 2) At most one active assignment per rfp_change_id (for updates)
DROP INDEX IF EXISTS "rfp_assignments_active_identity_idx";

CREATE UNIQUE INDEX IF NOT EXISTS "rfp_assignments_active_initial_idx"
  ON "rfp_assignments" ("canonical_identity")
  WHERE "status" <> 'reassigned' AND "assignment_kind" = 'initial';

CREATE UNIQUE INDEX IF NOT EXISTS "rfp_assignments_active_change_idx"
  ON "rfp_assignments" ("rfp_change_id")
  WHERE "rfp_change_id" IS NOT NULL AND "status" <> 'reassigned';
