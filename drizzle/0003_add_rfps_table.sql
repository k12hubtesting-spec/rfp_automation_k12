CREATE TABLE IF NOT EXISTS "rfps" (
  "id" serial PRIMARY KEY NOT NULL,
  "school_id" integer NOT NULL REFERENCES "schools"("id") ON DELETE CASCADE,
  "rfp_key" text NOT NULL,
  "title" text NOT NULL,
  "rfp_number" text DEFAULT '' NOT NULL,
  "due_date" text DEFAULT '' NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "detail_url" text DEFAULT '' NOT NULL,
  "documents" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "source_page_url" text DEFAULT '' NOT NULL,
  "links_found" boolean DEFAULT false NOT NULL,
  "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "rfps_school_rfp_key_idx" ON "rfps" ("school_id", "rfp_key");
CREATE INDEX IF NOT EXISTS "rfps_school_id_idx" ON "rfps" ("school_id");
CREATE INDEX IF NOT EXISTS "rfps_due_date_idx" ON "rfps" ("due_date");

ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "rfp_row_id" integer REFERENCES "rfps"("id") ON DELETE SET NULL;
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "links_unavailable" boolean DEFAULT false NOT NULL;
CREATE INDEX IF NOT EXISTS "rfp_changes_rfp_row_id_idx" ON "rfp_changes" ("rfp_row_id");
