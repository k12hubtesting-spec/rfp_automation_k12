-- Query performance indexes for /api/filtered-reports, /api/changes, /api/stats, and /api/admin/queue
-- Safe, non-destructive, idempotent for Neon PostgreSQL (apply via `npm run db:migrate`).

-- Pending webhook event scans (/api/changes fetchPending & /api/cron/worker drain)
CREATE INDEX IF NOT EXISTS "webhook_events_status_received_idx"
  ON "webhook_events" ("process_status", "received_at" DESC);

-- Changes & Manual Review filtering + grouped child lookups (/api/changes)
CREATE INDEX IF NOT EXISTS "rfp_changes_needs_review_detected_idx"
  ON "rfp_changes" ("needs_review", "detected_at" DESC);

CREATE INDEX IF NOT EXISTS "rfp_changes_change_type_created_idx"
  ON "rfp_changes" ("change_type", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "rfp_changes_school_detected_idx"
  ON "rfp_changes" ("school_id", "detected_at" DESC);

CREATE INDEX IF NOT EXISTS "rfp_changes_undo_snapshot_idx"
  ON "rfp_changes" ("created_at" DESC)
  WHERE "change_type" = 'not_relevant' AND ("raw_diff" ? '_undoSnapshot');

-- Processing log lateral lookups & fallback filtered logs (/api/filtered-reports)
CREATE INDEX IF NOT EXISTS "processing_log_webhook_event_id_id_idx"
  ON "processing_log" ("webhook_event_id", "id" DESC);

CREATE INDEX IF NOT EXISTS "processing_log_outcome_processed_idx"
  ON "processing_log" ("outcome", "processed_at" DESC);

-- Check ledger dedupe joins & window ordering (/api/filtered-reports)
CREATE INDEX IF NOT EXISTS "check_ledger_webhook_event_id_idx"
  ON "check_ledger" ("webhook_event_id");

CREATE INDEX IF NOT EXISTS "check_ledger_school_updated_idx"
  ON "check_ledger" ("school_id", "updated_at" DESC);

-- Pending duplicate pairs & rejected webhook attempts (/api/filtered-reports)
CREATE INDEX IF NOT EXISTS "possible_duplicates_status_created_idx"
  ON "possible_duplicates" ("status", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "webhook_attempts_result_attempted_idx"
  ON "webhook_attempts" ("result", "attempted_at" DESC);

-- Active assignment lookups by change or case-insensitive assignee name (/api/changes & /api/stats)
CREATE INDEX IF NOT EXISTS "rfp_assignments_change_status_idx"
  ON "rfp_assignments" ("rfp_change_id", "status");

CREATE INDEX IF NOT EXISTS "rfp_assignments_assignee_lower_status_idx"
  ON "rfp_assignments" (lower("assignee_name"), "status");
