CREATE TABLE IF NOT EXISTS "sources" (
  "id" serial PRIMARY KEY NOT NULL,
  "key" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "type" text NOT NULL,
  "base_url" text NOT NULL DEFAULT '',
  "is_active" boolean NOT NULL DEFAULT true,
  "terms_note" text NOT NULL DEFAULT '',
  "schedule" text NOT NULL DEFAULT '0 */6 * * *',
  "last_run_at" timestamp with time zone,
  "last_status" text NOT NULL DEFAULT 'idle',
  "last_error" text NOT NULL DEFAULT '',
  "last_summary" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "email_sources" (
  "id" serial PRIMARY KEY NOT NULL,
  "connection_id" integer NOT NULL REFERENCES "pagecrawl_connections"("id") ON DELETE CASCADE,
  "source_key" text NOT NULL DEFAULT 'multi',
  "name" text NOT NULL,
  "imap_host" text NOT NULL,
  "imap_port" integer NOT NULL DEFAULT 993,
  "imap_tls" boolean NOT NULL DEFAULT true,
  "username" text NOT NULL,
  "password_enc" text NOT NULL,
  "folder" text NOT NULL DEFAULT 'INBOX',
  "sender_rules" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "last_uid" integer NOT NULL DEFAULT 0,
  "is_active" boolean NOT NULL DEFAULT true,
  "last_poll_at" timestamp with time zone,
  "emails_processed" integer NOT NULL DEFAULT 0,
  "last_error" text NOT NULL DEFAULT '',
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "email_sources_connection_id_idx" ON "email_sources" ("connection_id");

CREATE TABLE IF NOT EXISTS "raw_emails" (
  "id" serial PRIMARY KEY NOT NULL,
  "email_source_id" integer NOT NULL REFERENCES "email_sources"("id") ON DELETE CASCADE,
  "connection_id" integer NOT NULL REFERENCES "pagecrawl_connections"("id") ON DELETE CASCADE,
  "uid" integer NOT NULL,
  "message_id" text NOT NULL DEFAULT '',
  "from_address" text NOT NULL DEFAULT '',
  "subject" text NOT NULL DEFAULT '',
  "received_at" timestamp with time zone,
  "headers" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "spf_dkim_status" text NOT NULL DEFAULT 'unknown',
  "text_body" text NOT NULL DEFAULT '',
  "html_body" text NOT NULL DEFAULT '',
  "process_status" text NOT NULL DEFAULT 'pending',
  "error" text NOT NULL DEFAULT '',
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "raw_emails_source_uid_idx" ON "raw_emails" ("email_source_id", "uid");
CREATE INDEX IF NOT EXISTS "raw_emails_connection_id_idx" ON "raw_emails" ("connection_id");

ALTER TABLE "rfps" ALTER COLUMN "school_id" DROP NOT NULL;
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "source_key" text NOT NULL DEFAULT 'pagecrawl';
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "external_id" text;
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "agency" text NOT NULL DEFAULT '';
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "state" text NOT NULL DEFAULT '';
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "posted_date" text NOT NULL DEFAULT '';
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "description" text NOT NULL DEFAULT '';
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "is_education" boolean NOT NULL DEFAULT true;
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "source_notice" text NOT NULL DEFAULT '';
ALTER TABLE "rfps" ADD COLUMN IF NOT EXISTS "raw" jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS "rfps_source_external_id_idx" ON "rfps" ("source_key", "external_id");
CREATE INDEX IF NOT EXISTS "rfps_source_key_idx" ON "rfps" ("source_key");
CREATE INDEX IF NOT EXISTS "rfps_is_education_idx" ON "rfps" ("is_education");

ALTER TABLE "rfp_changes" ALTER COLUMN "school_id" DROP NOT NULL;
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "source_key" text NOT NULL DEFAULT 'pagecrawl';
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "agency_name" text NOT NULL DEFAULT '';
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "is_education" boolean NOT NULL DEFAULT true;
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "posted_date" text NOT NULL DEFAULT '';
ALTER TABLE "rfp_changes" ADD COLUMN IF NOT EXISTS "source_notice" text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS "rfp_changes_source_key_idx" ON "rfp_changes" ("source_key");
CREATE INDEX IF NOT EXISTS "rfp_changes_is_education_idx" ON "rfp_changes" ("is_education");

INSERT INTO "sources" ("key", "name", "type", "base_url", "is_active", "terms_note", "schedule")
VALUES
  ('nc_evp', 'NC eVP (North Carolina)', 'open_json', 'https://evp.nc.gov/solicitations/', true, 'Public Power Pages entity-grid endpoint. Honors 2s delay and request cap.', '0 */6 * * *'),
  ('crw', 'CRW Consulting (E-Rate IFCB)', 'open_html', 'https://www.crwconsulting.com/ifcb/', false, 'Check CRW''s Terms of Use before enabling: they limit use to personal, non-commercial viewing.', '0 */6 * * *'),
  ('demandstar', 'DemandStar (Email Alerts)', 'email_imap', 'https://www.demandstar.com/app/suppliers/bids', true, 'Ingested only from saved-search alert emails via IMAP; no automated login or scraping.', '*/15 * * * *'),
  ('bidnet', 'BidNet Direct (Email Alerts)', 'email_imap', 'https://www.bidnetdirect.com/', true, 'Ingested only from saved-search alert emails via IMAP; no automated login or scraping.', '*/15 * * * *')
ON CONFLICT ("key") DO NOTHING;
