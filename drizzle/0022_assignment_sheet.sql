CREATE TABLE IF NOT EXISTS "assignment_assignees" (
  "id" serial PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "tab_name" text NOT NULL,
  "user_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "sort_order" integer NOT NULL DEFAULT 1,
  "is_active" boolean NOT NULL DEFAULT true,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "assignment_assignees_tab_name_idx" ON "assignment_assignees" ("tab_name");
CREATE INDEX IF NOT EXISTS "assignment_assignees_sort_order_idx" ON "assignment_assignees" ("sort_order");

CREATE TABLE IF NOT EXISTS "assignment_settings" (
  "id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
  "writes_enabled" boolean NOT NULL DEFAULT false,
  "start_from" timestamp with time zone NOT NULL DEFAULT now(),
  "last_assigned_assignee_id" integer REFERENCES "assignment_assignees"("id") ON DELETE SET NULL,
  "last_error" text NOT NULL DEFAULT '',
  "last_error_at" timestamp with time zone,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "rfp_assignments" (
  "id" serial PRIMARY KEY NOT NULL,
  "canonical_identity" text NOT NULL,
  "rfp_change_id" integer REFERENCES "rfp_changes"("id") ON DELETE SET NULL,
  "rfp_row_id" integer REFERENCES "rfps"("id") ON DELETE SET NULL,
  "school_id" integer REFERENCES "schools"("id") ON DELETE SET NULL,
  "connection_id" integer REFERENCES "pagecrawl_connections"("id") ON DELETE SET NULL,
  "assignee_id" integer NOT NULL REFERENCES "assignment_assignees"("id") ON DELETE RESTRICT,
  "assignee_name" text NOT NULL,
  "tab_name" text NOT NULL,
  "assigned_date_ist" text NOT NULL,
  "date_header" text NOT NULL,
  "school_name" text NOT NULL DEFAULT '',
  "rfp_number" text NOT NULL DEFAULT '',
  "rfp_title" text NOT NULL DEFAULT '',
  "portal_url" text NOT NULL DEFAULT '',
  "status" text NOT NULL DEFAULT 'pending_write',
  "sheet_row_number" integer,
  "sheet_index" integer,
  "write_attempts" integer NOT NULL DEFAULT 0,
  "last_error" text NOT NULL DEFAULT '',
  "assigned_at" timestamp with time zone NOT NULL DEFAULT now(),
  "written_at" timestamp with time zone,
  "reassigned_from_id" integer,
  "is_test" boolean NOT NULL DEFAULT false
);

CREATE UNIQUE INDEX IF NOT EXISTS "rfp_assignments_active_identity_idx" ON "rfp_assignments" ("canonical_identity") WHERE "status" <> 'reassigned';
CREATE INDEX IF NOT EXISTS "rfp_assignments_status_assigned_idx" ON "rfp_assignments" ("status", "assigned_at");
CREATE INDEX IF NOT EXISTS "rfp_assignments_date_ist_idx" ON "rfp_assignments" ("assigned_date_ist");
CREATE INDEX IF NOT EXISTS "rfp_assignments_assignee_idx" ON "rfp_assignments" ("assignee_id");
CREATE INDEX IF NOT EXISTS "rfp_assignments_change_id_idx" ON "rfp_assignments" ("rfp_change_id");

INSERT INTO "assignment_assignees" ("name", "tab_name", "sort_order", "is_active")
VALUES
  ('daksh', 'daksh', 1, true),
  ('vansh', 'vansh', 2, true),
  ('priyansh', 'priyansh', 3, true)
ON CONFLICT ("tab_name") DO NOTHING;

INSERT INTO "assignment_settings" ("id", "writes_enabled", "start_from")
VALUES (1, false, now())
ON CONFLICT ("id") DO NOTHING;
