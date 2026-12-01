// Phase 4: people, commitments, projects and areas (docs/plan.md Phase 4).
//
// - people: an optional category, and *keep in touch* (every N days).
// - notes: a dated log on a person, a task or a project (what was said, a
//   call, a follow-up). noted_at is when it happened, which you can change;
//   edits and deletes go through history like everything else. A note can name
//   a person and a task at once (a follow-up on Sam's task is in both logs).
//   Links are SET NULL so purging a task keeps the note on the person; a note
//   left with no link is removed by the purge job.
// - tasks.first_due_date: the first date a commitment was due (its deadline,
//   or for something owed to you, its expected date), kept when it moves, so
//   the ledger can say "renegotiated: was Dec 5". Set by the server.
// - projects.archived_at: archived (out of active lists, kept whole); restoring
//   clears it, status untouched.
// - areas: a review cadence and when it was last reviewed.
// - routines: person_id (an important date: a birthday, an anniversary),
//   prep_for (a prep routine, e.g. "buy a gift", tied to its date) and
//   origin_date (the original date, year 1904 when unknown, for "turns 61").
//   The 'anniversary' preset joins the list.
export default /* sql */ `
ALTER TABLE people ADD COLUMN IF NOT EXISTS category text CHECK (category IN ('family','friend','work','contractor','service','other'));
ALTER TABLE people ADD COLUMN IF NOT EXISTS keep_in_touch_days integer CHECK (keep_in_touch_days BETWEEN 1 AND 730);

CREATE TABLE IF NOT EXISTS notes (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key  uuid,
  person_id   bigint REFERENCES people(id) ON DELETE SET NULL,
  task_id     bigint REFERENCES tasks(id) ON DELETE SET NULL,
  project_id  bigint REFERENCES projects(id) ON DELETE SET NULL,
  kind        text NOT NULL DEFAULT 'note' CHECK (kind IN ('note','follow_up','call','message','meeting','replied')),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  noted_at    timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  UNIQUE (user_id, client_key)
);
CREATE INDEX IF NOT EXISTS notes_user ON notes (user_id, updated_at);
CREATE INDEX IF NOT EXISTS notes_person ON notes (person_id, noted_at) WHERE person_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notes_task ON notes (task_id, noted_at) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notes_project ON notes (project_id, noted_at) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notes_body_trgm ON notes USING gin (body gin_trgm_ops);
CREATE TRIGGER notes_touch BEFORE UPDATE ON notes FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS first_due_date date;
UPDATE tasks SET first_due_date = coalesce(deadline_date, expected_by) WHERE first_due_date IS NULL AND coalesce(deadline_date, expected_by) IS NOT NULL;

ALTER TABLE projects ADD COLUMN IF NOT EXISTS archived_at timestamptz;
UPDATE projects SET archived_at = updated_at, status = 'active' WHERE status = 'archived' AND archived_at IS NULL;

ALTER TABLE areas ADD COLUMN IF NOT EXISTS review_every_days integer CHECK (review_every_days BETWEEN 1 AND 366);
ALTER TABLE areas ADD COLUMN IF NOT EXISTS last_reviewed_at timestamptz;

ALTER TABLE routines ADD COLUMN IF NOT EXISTS person_id bigint REFERENCES people(id) ON DELETE SET NULL;
ALTER TABLE routines ADD COLUMN IF NOT EXISTS prep_for bigint REFERENCES routines(id) ON DELETE CASCADE;
ALTER TABLE routines ADD COLUMN IF NOT EXISTS origin_date date;
CREATE INDEX IF NOT EXISTS routines_person ON routines (person_id) WHERE person_id IS NOT NULL;
ALTER TABLE routines DROP CONSTRAINT IF EXISTS routines_preset_check;
ALTER TABLE routines ADD CONSTRAINT routines_preset_check CHECK (preset IN ('communication','chore','bill','maintenance','habit','work','admin','anniversary','custom'));
`;
