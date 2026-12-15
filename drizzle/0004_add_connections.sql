ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;

CREATE TABLE IF NOT EXISTS "pagecrawl_connections" (
  "id" serial PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "owner_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "api_key_enc" text DEFAULT '' NOT NULL,
  "workspace_id" text DEFAULT '' NOT NULL,
  "webhook_secret_enc" text DEFAULT '' NOT NULL,
  "webhook_token" text NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "last_import_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "pagecrawl_connections_webhook_token_idx" ON "pagecrawl_connections" ("webhook_token");
CREATE INDEX IF NOT EXISTS "pagecrawl_connections_owner_idx" ON "pagecrawl_connections" ("owner_user_id");

ALTER TABLE "schools" ADD COLUMN IF NOT EXISTS "connection_id" integer REFERENCES "pagecrawl_connections"("id") ON DELETE CASCADE;
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "connection_id" integer REFERENCES "pagecrawl_connections"("id") ON DELETE CASCADE;
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "connection_id" integer REFERENCES "pagecrawl_connections"("id") ON DELETE CASCADE;
ALTER TABLE "page_errors" ADD COLUMN IF NOT EXISTS "connection_id" integer REFERENCES "pagecrawl_connections"("id") ON DELETE CASCADE;
ALTER TABLE "webhook_events" ADD COLUMN IF NOT EXISTS "connection_id" integer REFERENCES "pagecrawl_connections"("id") ON DELETE CASCADE;

DROP INDEX IF EXISTS "schools_pagecrawl_page_id_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "schools_conn_pagecrawl_page_id_idx" ON "schools" ("connection_id", "pagecrawl_page_id");
CREATE INDEX IF NOT EXISTS "schools_connection_id_idx" ON "schools" ("connection_id");
CREATE INDEX IF NOT EXISTS "rfps_connection_id_idx" ON "rfps" ("connection_id");
CREATE INDEX IF NOT EXISTS "rfp_changes_connection_id_idx" ON "rfp_changes" ("connection_id");
CREATE INDEX IF NOT EXISTS "page_errors_connection_id_idx" ON "page_errors" ("connection_id");
CREATE INDEX IF NOT EXISTS "webhook_events_connection_id_idx" ON "webhook_events" ("connection_id");
