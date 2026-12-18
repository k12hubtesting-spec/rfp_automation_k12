ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_associate_all_schools BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE schools ADD COLUMN IF NOT EXISTS normalized_url TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS schools_normalized_url_idx ON schools (normalized_url);

CREATE TABLE IF NOT EXISTS user_schools (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  access_source TEXT NOT NULL DEFAULT 'workspace_sync',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS user_schools_user_school_idx ON user_schools (user_id, school_id);
CREATE INDEX IF NOT EXISTS user_schools_user_id_idx ON user_schools (user_id);
CREATE INDEX IF NOT EXISTS user_schools_school_id_idx ON user_schools (school_id);

CREATE TABLE IF NOT EXISTS url_rotation_state (
  id SERIAL PRIMARY KEY,
  normalized_url TEXT NOT NULL,
  last_assigned_assignee_id INTEGER REFERENCES assignment_assignees(id) ON DELETE SET NULL,
  last_assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assignment_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS url_rotation_state_norm_url_idx ON url_rotation_state (normalized_url);
