CREATE TABLE IF NOT EXISTS "agencies" (
  "id" serial PRIMARY KEY NOT NULL,
  "canonical_name" text NOT NULL,
  "normalized_name" text NOT NULL UNIQUE,
  "state" text NOT NULL DEFAULT '',
  "type" text NOT NULL DEFAULT 'school_district',
  "page_url" text NOT NULL DEFAULT '',
  "domain" text NOT NULL DEFAULT '',
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "agency_aliases" (
  "id" serial PRIMARY KEY NOT NULL,
  "agency_id" integer NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "alias_name" text NOT NULL,
  "normalized_alias" text NOT NULL UNIQUE,
  "source_key" text NOT NULL DEFAULT 'pagecrawl',
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "agency_aliases_agency_id_idx" ON "agency_aliases" ("agency_id");

CREATE TABLE IF NOT EXISTS "rfp_sources" (
  "id" serial PRIMARY KEY NOT NULL,
  "rfp_id" integer NOT NULL REFERENCES "rfps"("id") ON DELETE CASCADE,
  "source_key" text NOT NULL,
  "external_id" text NOT NULL,
  "source_url" text NOT NULL DEFAULT '',
  "first_seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  "raw" jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE UNIQUE INDEX IF NOT EXISTS "rfp_sources_source_ext_idx" ON "rfp_sources" ("source_key", "external_id");
CREATE INDEX IF NOT EXISTS "rfp_sources_rfp_id_idx" ON "rfp_sources" ("rfp_id");

CREATE TABLE IF NOT EXISTS "possible_duplicates" (
  "id" serial PRIMARY KEY NOT NULL,
  "rfp_id_a" integer NOT NULL REFERENCES "rfps"("id") ON DELETE CASCADE,
  "rfp_id_b" integer NOT NULL REFERENCES "rfps"("id") ON DELETE CASCADE,
  "agency_id" integer REFERENCES "agencies"("id") ON DELETE SET NULL,
  "reason" text NOT NULL,
  "similarity" real NOT NULL DEFAULT 0,
  "status" text NOT NULL DEFAULT 'pending',
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "resolved_at" timestamp with time zone
);

CREATE UNIQUE INDEX IF NOT EXISTS "possible_duplicates_pair_idx" ON "possible_duplicates" ("rfp_id_a", "rfp_id_b");

ALTER TABLE "schools" ADD COLUMN IF NOT EXISTS "agency_id" integer REFERENCES "agencies"("id") ON DELETE SET NULL;
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "agency_id" integer REFERENCES "agencies"("id") ON DELETE SET NULL;
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "canonical_key" text;
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "field_sources" jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "agency_id" integer REFERENCES "agencies"("id") ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "rfps_canonical_key_idx" ON "rfps" ("canonical_key");
CREATE INDEX IF NOT EXISTS "schools_agency_id_idx" ON "schools" ("agency_id");
CREATE INDEX IF NOT EXISTS "rfps_agency_id_idx" ON "rfps" ("agency_id");
CREATE INDEX IF NOT EXISTS "rfp_changes_agency_id_idx" ON "rfp_changes" ("agency_id");
