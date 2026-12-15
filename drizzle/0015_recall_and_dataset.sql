CREATE TABLE IF NOT EXISTS labelled_dataset (
  id SERIAL PRIMARY KEY,
  dedupe_key TEXT NOT NULL,
  source TEXT NOT NULL,
  school_name TEXT NOT NULL DEFAULT '',
  diff_json JSONB NOT NULL,
  is_rfp_change BOOLEAN NOT NULL,
  change_type TEXT NOT NULL,
  rfp_title TEXT NOT NULL DEFAULT '',
  rfp_number TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS labelled_dataset_dedupe_key_idx ON labelled_dataset (dedupe_key);
CREATE INDEX IF NOT EXISTS labelled_dataset_source_idx ON labelled_dataset (source);

CREATE TABLE IF NOT EXISTS hidden_sample_reviews (
  id SERIAL PRIMARY KEY,
  ref_kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  school_name TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  changed_lines TEXT NOT NULL DEFAULT '',
  verdict TEXT NOT NULL,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS hidden_sample_reviews_ref_idx ON hidden_sample_reviews (ref_kind, ref_id);
