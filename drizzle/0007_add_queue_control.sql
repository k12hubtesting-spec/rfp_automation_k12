CREATE TABLE IF NOT EXISTS "diff_cache" (
  "diff_hash" text PRIMARY KEY NOT NULL,
  "items" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "worker_control" (
  "id" integer PRIMARY KEY NOT NULL DEFAULT 1,
  "is_paused" boolean NOT NULL DEFAULT false,
  "paused_until" timestamp with time zone,
  "pause_reason" text NOT NULL DEFAULT '',
  "rpm_limit" integer NOT NULL DEFAULT 15,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

INSERT INTO "worker_control" ("id", "is_paused", "rpm_limit")
VALUES (1, false, 15)
ON CONFLICT ("id") DO NOTHING;
