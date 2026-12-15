ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "must_change_password" boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "access_policy_config" (
  "id" integer PRIMARY KEY NOT NULL DEFAULT 1,
  "team_wide_access" boolean NOT NULL DEFAULT true,
  "blocked_pages" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "blocked_apis" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "blocked_fields" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "blocked_actions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "updated_by_user_id" integer,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

INSERT INTO "access_policy_config" ("id", "team_wide_access", "blocked_pages", "blocked_apis", "blocked_fields", "blocked_actions")
VALUES (1, true, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)
ON CONFLICT ("id") DO NOTHING;

CREATE TABLE IF NOT EXISTS "access_policy_history" (
  "id" serial PRIMARY KEY NOT NULL,
  "actor_user_id" integer,
  "actor_email" text NOT NULL DEFAULT '',
  "summary" text NOT NULL DEFAULT '',
  "previous_config" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "next_config" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "access_policy_history_created_idx" ON "access_policy_history" ("created_at");
