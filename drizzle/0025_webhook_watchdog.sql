CREATE TABLE IF NOT EXISTS "webhook_watchdog_state" (
  "id" serial PRIMARY KEY NOT NULL,
  "connection_id" integer NOT NULL REFERENCES "pagecrawl_connections"("id") ON DELETE CASCADE,
  "checked_at" timestamp with time zone NOT NULL DEFAULT now(),
  "hook_id" text NOT NULL DEFAULT '',
  "hook_exists" boolean NOT NULL DEFAULT false,
  "hook_active" boolean NOT NULL DEFAULT false,
  "hook_host" text NOT NULL DEFAULT '',
  "expected_host" text NOT NULL DEFAULT '',
  "host_matches" boolean NOT NULL DEFAULT false,
  "events_subscribed" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "last_pc_status" text NOT NULL DEFAULT '',
  "last_accepted_webhook_at" timestamp with time zone,
  "last_test_at" timestamp with time zone,
  "last_test_ok" boolean,
  "last_test_error" text NOT NULL DEFAULT '',
  "self_heal_attempted_at" timestamp with time zone,
  "self_heal_result" text NOT NULL DEFAULT '',
  "alerts" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_watchdog_state_conn_idx" ON "webhook_watchdog_state" ("connection_id");

CREATE TABLE IF NOT EXISTS "webhook_watchdog_logs" (
  "id" serial PRIMARY KEY NOT NULL,
  "connection_id" integer REFERENCES "pagecrawl_connections"("id") ON DELETE CASCADE,
  "event_type" text NOT NULL,
  "severity" text NOT NULL DEFAULT 'info',
  "message" text NOT NULL,
  "gap_start_at" timestamp with time zone,
  "gap_end_at" timestamp with time zone,
  "checks_recovered" integer NOT NULL DEFAULT 0,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "webhook_watchdog_logs_created_idx" ON "webhook_watchdog_logs" ("created_at");
CREATE INDEX IF NOT EXISTS "webhook_watchdog_logs_conn_idx" ON "webhook_watchdog_logs" ("connection_id");
