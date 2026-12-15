ALTER TABLE "schools"
  ADD COLUMN IF NOT EXISTS "last_content_seen_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "last_content_change_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "last_content_hash" text,
  ADD COLUMN IF NOT EXISTS "content_state" text DEFAULT 'no_data' NOT NULL,
  ADD COLUMN IF NOT EXISTS "content_state_reason" text DEFAULT '' NOT NULL,
  ADD COLUMN IF NOT EXISTS "last_rfp_change_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "rfp_change_count" integer DEFAULT 0 NOT NULL;

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "show_other_changes" boolean DEFAULT false NOT NULL;
