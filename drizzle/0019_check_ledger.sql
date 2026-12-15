CREATE TABLE IF NOT EXISTS "check_ledger" (
  "id" serial PRIMARY KEY NOT NULL,
  "connection_id" integer REFERENCES "pagecrawl_connections"("id") ON DELETE CASCADE,
  "page_id" text NOT NULL,
  "check_id" text NOT NULL,
  "school_id" integer REFERENCES "schools"("id") ON DELETE SET NULL,
  "webhook_event_id" integer REFERENCES "webhook_events"("id") ON DELETE SET NULL,
  "source_path" text NOT NULL,
  "received_at" timestamp with time zone DEFAULT now() NOT NULL,
  "content_hash" text DEFAULT '' NOT NULL,
  "previous_content_hash" text DEFAULT '' NOT NULL,
  "has_diff" boolean DEFAULT false NOT NULL,
  "diff_size" integer DEFAULT 0 NOT NULL,
  "contents_size" integer DEFAULT 0 NOT NULL,
  "raw_pagecrawl_status" text DEFAULT '' NOT NULL,
  "outcome" text DEFAULT 'pending' NOT NULL,
  "outcome_detail" text DEFAULT '' NOT NULL,
  "linked_change_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "admin_preserved" boolean DEFAULT false NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "check_ledger_conn_page_check_idx"
  ON "check_ledger" ("connection_id", "page_id", "check_id");
CREATE INDEX IF NOT EXISTS "check_ledger_outcome_idx"
  ON "check_ledger" ("outcome");
CREATE INDEX IF NOT EXISTS "check_ledger_received_at_idx"
  ON "check_ledger" ("received_at");
