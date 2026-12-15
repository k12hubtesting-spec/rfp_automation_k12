ALTER TABLE rfp_changes
  ADD COLUMN IF NOT EXISTS admin_corrected boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS type_corrections (
  id serial PRIMARY KEY,
  change_id integer REFERENCES rfp_changes(id) ON DELETE CASCADE,
  school_id integer REFERENCES schools(id) ON DELETE SET NULL,
  diff_signature text NOT NULL DEFAULT '',
  old_type text NOT NULL,
  corrected_type text NOT NULL,
  corrected_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS type_corrections_change_id_idx ON type_corrections(change_id);
