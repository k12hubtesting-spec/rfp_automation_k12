CREATE TABLE IF NOT EXISTS "gemini_rate_limits" (
  "bucket_key" text PRIMARY KEY NOT NULL,
  "pacific_date" text NOT NULL,
  "calls_today" integer DEFAULT 0 NOT NULL,
  "recent_timestamps" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "paused_until" timestamp with time zone,
  "pause_reason" text DEFAULT '' NOT NULL,
  "last_429_type" text,
  "last_429_at" timestamp with time zone,
  "last_429_detail" text DEFAULT '' NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

