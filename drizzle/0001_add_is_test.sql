ALTER TABLE "schools" ADD COLUMN IF NOT EXISTS "is_test" boolean DEFAULT false NOT NULL;
CREATE INDEX IF NOT EXISTS "schools_is_test_idx" ON "schools" ("is_test");
