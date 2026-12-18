CREATE TABLE IF NOT EXISTS dismissed_records (
  id SERIAL PRIMARY KEY,
  ref_kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  dismissed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  dismissed_by_email TEXT NOT NULL DEFAULT '',
  source_section TEXT NOT NULL DEFAULT 'new_rfps',
  connection_id INTEGER REFERENCES pagecrawl_connections(id) ON DELETE SET NULL,
  school_id INTEGER REFERENCES schools(id) ON DELETE SET NULL,
  school_name TEXT NOT NULL DEFAULT '',
  school_url TEXT NOT NULL DEFAULT '',
  pagecrawl_link TEXT NOT NULL DEFAULT '',
  source_key TEXT NOT NULL DEFAULT 'pagecrawl',
  rfp_title TEXT NOT NULL DEFAULT '',
  rfp_id TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  diff_lines TEXT NOT NULL DEFAULT '',
  previous_change_type TEXT NOT NULL DEFAULT 'other',
  previous_needs_review BOOLEAN NOT NULL DEFAULT false,
  previous_review_status TEXT NOT NULL DEFAULT 'new',
  previous_is_important BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'pending',
  dismissed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
  resolved_at TIMESTAMPTZ,
  resolved_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS dismissed_records_ref_idx ON dismissed_records (ref_kind, ref_id);
CREATE INDEX IF NOT EXISTS dismissed_records_user_status_idx ON dismissed_records (dismissed_by_user_id, status, expires_at);
CREATE INDEX IF NOT EXISTS dismissed_records_status_expires_idx ON dismissed_records (status, expires_at);

-- Backfill existing _undoSnapshot dismissed records within their 7-day retention window
INSERT INTO dismissed_records (
  ref_kind,
  ref_id,
  dismissed_by_user_id,
  dismissed_by_email,
  source_section,
  connection_id,
  school_id,
  school_name,
  school_url,
  pagecrawl_link,
  source_key,
  rfp_title,
  rfp_id,
  due_date,
  summary,
  previous_change_type,
  previous_needs_review,
  previous_review_status,
  previous_is_important,
  status,
  dismissed_at,
  expires_at
)
SELECT
  'rfp_change',
  rc.id,
  COALESCE(tc.corrected_by, aa.user_id),
  COALESCE(u.email, ''),
  CASE
    WHEN COALESCE((rc.raw_diff->'_undoSnapshot'->>'needsReview')::boolean, false) THEN 'manual_review'
    ELSE 'new_rfps'
  END,
  rc.connection_id,
  rc.school_id,
  COALESCE(s.name, rc.agency_name, 'Direct Source'),
  COALESCE(s.page_url, ''),
  COALESCE(s.pagecrawl_link, ''),
  COALESCE(rc.source_key, 'pagecrawl'),
  COALESCE(rc.rfp_title, ''),
  COALESCE(rc.rfp_id, ''),
  COALESCE(rc.due_date, ''),
  COALESCE(rc.summary, ''),
  COALESCE(rc.raw_diff->'_undoSnapshot'->>'changeType', 'other'),
  COALESCE((rc.raw_diff->'_undoSnapshot'->>'needsReview')::boolean, false),
  COALESCE(rc.raw_diff->'_undoSnapshot'->>'reviewStatus', 'new'),
  COALESCE((rc.raw_diff->'_undoSnapshot'->>'isImportant')::boolean, false),
  CASE WHEN rc.updated_at + INTERVAL '7 days' <= NOW() THEN 'soft_deleted' ELSE 'pending' END,
  rc.updated_at,
  rc.updated_at + INTERVAL '7 days'
FROM rfp_changes rc
LEFT JOIN schools s ON s.id = rc.school_id
LEFT JOIN LATERAL (
  SELECT corrected_by
  FROM type_corrections
  WHERE change_id = rc.id
    AND corrected_type = 'not_relevant'
  ORDER BY created_at DESC, id DESC
  LIMIT 1
) tc ON true
LEFT JOIN LATERAL (
  SELECT aas.user_id
  FROM rfp_assignments ra
  INNER JOIN assignment_assignees aas ON aas.id = ra.assignee_id
  WHERE ra.rfp_change_id = rc.id
    AND aas.user_id IS NOT NULL
  ORDER BY ra.assigned_at DESC, ra.id DESC
  LIMIT 1
) aa ON true
LEFT JOIN users u ON u.id = COALESCE(tc.corrected_by, aa.user_id)
WHERE rc.change_type = 'not_relevant'
  AND rc.raw_diff ? '_undoSnapshot'
ON CONFLICT (ref_kind, ref_id) DO NOTHING;

UPDATE dismissed_records
SET deleted_at = NOW(), resolved_at = COALESCE(resolved_at, NOW())
WHERE status = 'soft_deleted' AND deleted_at IS NULL;
