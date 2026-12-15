-- Add missing indexes for RFP detail history, filtered reports ordering, and log lookups
CREATE INDEX IF NOT EXISTS "rfp_changes_rfp_row_id_idx" ON "rfp_changes" ("rfp_row_id");
CREATE INDEX IF NOT EXISTS "rfp_changes_created_at_idx" ON "rfp_changes" ("created_at");
CREATE INDEX IF NOT EXISTS "check_ledger_updated_at_idx" ON "check_ledger" ("updated_at");
CREATE INDEX IF NOT EXISTS "processing_log_webhook_event_id_idx" ON "processing_log" ("webhook_event_id");
