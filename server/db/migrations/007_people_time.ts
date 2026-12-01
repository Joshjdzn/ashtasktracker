// Phase 3: people and follow-ups, and recorded time.
// - "for" joins the roles: something you do for someone, which isn't a promise
//   (promised_to) or their request (requester).
// - follow_up_date: the day to follow up (on a delegated task, something owed to
//   you, or a conversation); next_follow_up_at is its resolved instant (09:00
//   your time) for reminders. expected_by (when what's owed is due) and
//   follow_up_every_days (the cadence) were in the tasks table from Phase 1.
// - Reminders and notifications arrive in 008.
export default /* sql */ `
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS follow_up_date date;
CREATE INDEX IF NOT EXISTS tasks_follow_up_date ON tasks (user_id, follow_up_date) WHERE completed_at IS NULL AND deleted_at IS NULL AND follow_up_date IS NOT NULL;
ALTER TABLE task_people DROP CONSTRAINT IF EXISTS task_people_role_check;
ALTER TABLE task_people ADD CONSTRAINT task_people_role_check CHECK (role IN ('requester','promised_to','responsible','involved','waiting_on','for'));
`;
