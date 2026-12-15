-- Enable pg_trgm for fast ILIKE / trigram search on school name, RFP title, and RFP ID
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS "schools" (
  "id" serial PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "page_url" text NOT NULL,
  "pagecrawl_page_id" text NOT NULL,
  "pagecrawl_link" text DEFAULT '' NOT NULL,
  "labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" text DEFAULT 'ok' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "schools_pagecrawl_page_id_idx" ON "schools" ("pagecrawl_page_id");
CREATE INDEX IF NOT EXISTS "schools_name_idx" ON "schools" ("name");
CREATE INDEX IF NOT EXISTS "schools_status_idx" ON "schools" ("status");
CREATE INDEX IF NOT EXISTS "schools_name_trgm_idx" ON "schools" USING gin ("name" gin_trgm_ops);

CREATE TABLE IF NOT EXISTS "webhook_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "received_at" timestamp with time zone DEFAULT now() NOT NULL,
  "headers" jsonb NOT NULL,
  "raw_body" text NOT NULL,
  "parsed_body" jsonb,
  "dedupe_key" text NOT NULL,
  "process_status" text DEFAULT 'pending' NOT NULL,
  "error" text
);

CREATE UNIQUE INDEX IF NOT EXISTS "webhook_events_dedupe_key_idx" ON "webhook_events" ("dedupe_key");
CREATE INDEX IF NOT EXISTS "webhook_events_received_at_idx" ON "webhook_events" ("received_at");
CREATE INDEX IF NOT EXISTS "webhook_events_process_status_idx" ON "webhook_events" ("process_status");

CREATE TABLE IF NOT EXISTS "rfp_changes" (
  "id" serial PRIMARY KEY NOT NULL,
  "change_key" text NOT NULL,
  "school_id" integer NOT NULL REFERENCES "schools"("id") ON DELETE CASCADE,
  "detected_at" timestamp with time zone NOT NULL,
  "change_type" text NOT NULL,
  "rfp_title" text DEFAULT '' NOT NULL,
  "rfp_id" text DEFAULT '' NOT NULL,
  "due_date" text DEFAULT '' NOT NULL,
  "old_value" text DEFAULT '' NOT NULL,
  "new_value" text DEFAULT '' NOT NULL,
  "summary" text DEFAULT '' NOT NULL,
  "confidence" real DEFAULT 0 NOT NULL,
  "needs_review" boolean DEFAULT false NOT NULL,
  "review_status" text DEFAULT 'new' NOT NULL,
  "notes" text DEFAULT '' NOT NULL,
  "raw_diff" jsonb NOT NULL,
  "ai_summary" text DEFAULT '' NOT NULL,
  "ai_priority_score" real,
  "sheet_synced_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "rfp_changes_change_key_idx" ON "rfp_changes" ("change_key");
CREATE INDEX IF NOT EXISTS "rfp_changes_detected_at_idx" ON "rfp_changes" ("detected_at");
CREATE INDEX IF NOT EXISTS "rfp_changes_school_id_idx" ON "rfp_changes" ("school_id");
CREATE INDEX IF NOT EXISTS "rfp_changes_change_type_idx" ON "rfp_changes" ("change_type");
CREATE INDEX IF NOT EXISTS "rfp_changes_review_status_idx" ON "rfp_changes" ("review_status");
CREATE INDEX IF NOT EXISTS "rfp_changes_due_date_idx" ON "rfp_changes" ("due_date");
CREATE INDEX IF NOT EXISTS "rfp_changes_needs_review_idx" ON "rfp_changes" ("needs_review");
CREATE INDEX IF NOT EXISTS "rfp_changes_title_trgm_idx" ON "rfp_changes" USING gin ("rfp_title" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "rfp_changes_rfp_id_trgm_idx" ON "rfp_changes" USING gin ("rfp_id" gin_trgm_ops);

CREATE TABLE IF NOT EXISTS "processing_log" (
  "id" serial PRIMARY KEY NOT NULL,
  "webhook_event_id" integer REFERENCES "webhook_events"("id") ON DELETE SET NULL,
  "school_id" integer REFERENCES "schools"("id") ON DELETE SET NULL,
  "change_key" text DEFAULT '' NOT NULL,
  "outcome" text NOT NULL,
  "details" text DEFAULT '' NOT NULL,
  "processed_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "processing_log_processed_at_idx" ON "processing_log" ("processed_at");
CREATE INDEX IF NOT EXISTS "processing_log_outcome_idx" ON "processing_log" ("outcome");
CREATE INDEX IF NOT EXISTS "processing_log_change_key_idx" ON "processing_log" ("change_key");

CREATE TABLE IF NOT EXISTS "page_errors" (
  "id" serial PRIMARY KEY NOT NULL,
  "school_id" integer NOT NULL REFERENCES "schools"("id") ON DELETE CASCADE,
  "status" text NOT NULL,
  "error_message" text DEFAULT '' NOT NULL,
  "first_seen" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen" timestamp with time zone DEFAULT now() NOT NULL,
  "resolved_at" timestamp with time zone,
  "sheet_synced_at" timestamp with time zone
);

CREATE UNIQUE INDEX IF NOT EXISTS "page_errors_school_id_idx" ON "page_errors" ("school_id");
CREATE INDEX IF NOT EXISTS "page_errors_last_seen_idx" ON "page_errors" ("last_seen");

CREATE TABLE IF NOT EXISTS "users" (
  "id" serial PRIMARY KEY NOT NULL,
  "email" text NOT NULL,
  "password_hash" text NOT NULL,
  "role" text DEFAULT 'admin' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "users_email_idx" ON "users" ("email");

CREATE TABLE IF NOT EXISTS "job_runs" (
  "id" serial PRIMARY KEY NOT NULL,
  "job_type" text NOT NULL,
  "status" text NOT NULL,
  "summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone
);

CREATE INDEX IF NOT EXISTS "job_runs_type_started_idx" ON "job_runs" ("job_type", "started_at");
