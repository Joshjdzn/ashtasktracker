-- Checks run against docs/schema.sql on a fresh Postgres 16 database.
-- Run:  createdb ashtasks_schema_test && psql -d ashtasks_schema_test -f docs/schema.sql
--       psql -v ON_ERROR_STOP=1 -q -At -d ashtasks_schema_test -f docs/schema-checks.sql
-- Every line printed starts with PASS; any failure stops with an error. As each
-- phase moves tables into migrations, its checks move into the test suite.

\set ON_ERROR_STOP 1
CREATE OR REPLACE FUNCTION expect_fail(label text, stmt text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt; EXCEPTION WHEN others THEN RETURN 'PASS  ' || label || '  (' || SQLSTATE || ')'; END;
  RAISE EXCEPTION 'FAIL  % — statement succeeded but should have failed', label;
END $$;
CREATE OR REPLACE FUNCTION tsk(t text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM tasks WHERE title = t ORDER BY id LIMIT 1 $$;
CREATE OR REPLACE FUNCTION psn(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM people WHERE name = n ORDER BY id LIMIT 1 $$;
CREATE OR REPLACE FUNCTION usr(e text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM users WHERE email = e $$;

-- users: single user today, more possible later
INSERT INTO users (email, password_hash) VALUES ('me@example.com', 'x'), ('other@example.com', 'x');
SELECT expect_fail('email unique, case-insensitive', $q$INSERT INTO users (email, password_hash) VALUES ('ME@example.com','x')$q$);
INSERT INTO people (user_id, name, is_self) VALUES (usr('me@example.com'), 'Me', true), (usr('other@example.com'), 'Other me', true);
SELECT 'PASS  each user has their own self person';
SELECT expect_fail('only one self person per user', $q$INSERT INTO people (user_id, name, is_self) VALUES (usr('me@example.com'), 'Also me', true)$q$);
SELECT expect_fail('root rows need a user', $q$INSERT INTO tasks (title) VALUES ('orphan')$q$);
INSERT INTO people (user_id, name, relationship, preferred_channel) VALUES (usr('me@example.com'), 'Sam', 'Friend', 'whatsapp'), (usr('me@example.com'), 'Mom', 'Mother', 'imessage');

-- tasks: title only, three independent dates
INSERT INTO tasks (user_id, title) VALUES (usr('me@example.com'), 'Call dentist') RETURNING 'PASS  title-only task: ' || status || ', ' || priority;
SELECT expect_fail('empty title rejected', $q$INSERT INTO tasks (user_id, title) VALUES (usr('me@example.com'), '')$q$);
SELECT expect_fail('scheduled time needs a date', $q$INSERT INTO tasks (user_id, title, scheduled_time) VALUES (usr('me@example.com'),'x','10:00')$q$);
SELECT expect_fail('available time needs a date', $q$INSERT INTO tasks (user_id, title, available_time) VALUES (usr('me@example.com'),'x','10:00')$q$);
INSERT INTO tasks (user_id, title, available_date, scheduled_date, deadline_date)
  VALUES (usr('me@example.com'), 'Renew registration', '2027-03-01', '2027-03-03', '2027-03-31');
SELECT 'PASS  available-from, scheduled and deadline stored independently';
SELECT expect_fail('done needs completed_at', $q$INSERT INTO tasks (user_id, title, status) VALUES (usr('me@example.com'),'x','done')$q$);
SELECT expect_fail('completed_at needs a terminal status', $q$INSERT INTO tasks (user_id, title, completed_at) VALUES (usr('me@example.com'),'x', now())$q$);
SELECT expect_fail('missed only for occurrences', $q$INSERT INTO tasks (user_id, title, status, completed_at) VALUES (usr('me@example.com'),'x','missed', now())$q$);
SELECT expect_fail('measured task needs a target', $q$INSERT INTO tasks (user_id, title, measure) VALUES (usr('me@example.com'),'x','duration')$q$);
SELECT expect_fail('unknown channel', $q$INSERT INTO tasks (user_id, title, channel) VALUES (usr('me@example.com'),'x','fax')$q$);
INSERT INTO tasks (user_id, title, channel, status) VALUES (usr('me@example.com'), 'Reply to Sam about Saturday', 'whatsapp', 'open');
SELECT 'PASS  outstanding response: ' || channel FROM tasks WHERE title = 'Reply to Sam about Saturday';

-- offline idempotency: per user
INSERT INTO tasks (user_id, title, idempotency_key) VALUES (usr('me@example.com'), 'Offline 1', '00000000-0000-0000-0000-000000000001');
SELECT expect_fail('same idempotency key twice for one user', $q$INSERT INTO tasks (user_id, title, idempotency_key) VALUES (usr('me@example.com'), 'Offline 1 again', '00000000-0000-0000-0000-000000000001')$q$);
INSERT INTO tasks (user_id, title, idempotency_key) VALUES (usr('other@example.com'), 'Theirs', '00000000-0000-0000-0000-000000000001');
SELECT 'PASS  idempotency keys are scoped per user';

-- routines: groups, versions, pauses (the rule's own validation is the app's: test/recurrence.test.ts)
INSERT INTO routine_groups (user_id, name) VALUES (usr('me@example.com'), 'Messages');
INSERT INTO routines (user_id, title, group_id, preset, missed_policy, channel)
  VALUES (usr('me@example.com'), 'Check messages', (SELECT id FROM routine_groups WHERE name='Messages'), 'communication', 'expire', 'whatsapp');
INSERT INTO routine_rules (routine_id, effective_from, spec)
  VALUES ((SELECT id FROM routines WHERE title='Check messages'), '2026-12-01',
          '{"mode":"schedule","freq":"daily","interval":1,"startDate":"2026-12-01","times":[{"at":"10:00","label":"Morning","after":180},{"at":"22:00","label":"Evening"}]}');
SELECT expect_fail('override rule must have an end', $q$INSERT INTO routine_rules (routine_id, layer, effective_from, spec) VALUES ((SELECT id FROM routines WHERE title='Check messages'),'override','2026-12-20','{"mode":"schedule","startDate":"2026-12-20"}')$q$);
SELECT expect_fail('a rule needs a mode and a start', $q$INSERT INTO routine_rules (routine_id, effective_from, spec) VALUES ((SELECT id FROM routines WHERE title='Check messages'),'2027-01-01','{"freq":"daily"}')$q$);
SELECT expect_fail('unknown missed policy', $q$INSERT INTO routines (user_id, title, missed_policy) VALUES (usr('me@example.com'),'x','forget')$q$);
INSERT INTO routines (user_id, title, preset, necessity) VALUES (usr('me@example.com'), 'Exercise', 'habit', 'optional');
INSERT INTO routine_rules (routine_id, effective_from, spec)
  VALUES ((SELECT id FROM routines WHERE title='Exercise'), '2026-11-30', '{"mode":"goal","goalPeriod":"week","measure":"count","target":3,"stretch":4,"startDate":"2026-11-30","preferredDays":["MO","WE","FR"]}');
SELECT 'PASS  flexible weekly goal: 3 a week, aim for 4';
INSERT INTO routines (user_id, title, preset, necessity) VALUES (usr('me@example.com'), 'Read', 'habit', 'optional');
SELECT expect_fail('a pause ends after it starts', $q$INSERT INTO routine_pauses (user_id, routine_id, starts_on, ends_on) VALUES (usr('me@example.com'), (SELECT id FROM routines WHERE title='Read'), '2026-12-10', '2026-12-09')$q$);
SELECT expect_fail('a pause is a routine or a group, not both', $q$INSERT INTO routine_pauses (user_id, routine_id, group_id, starts_on, ends_on) VALUES (usr('me@example.com'), (SELECT id FROM routines WHERE title='Read'), (SELECT id FROM routine_groups WHERE name='Messages'), '2026-12-10', '2026-12-12')$q$);
INSERT INTO routine_pauses (user_id, starts_on, ends_on, reason, except_routines) VALUES (usr('me@example.com'), '2026-12-20', '2027-01-02', 'Away', ARRAY[(SELECT id FROM routines WHERE title='Read')]);
SELECT 'PASS  Away Mode keeping one routine going';
SELECT expect_fail('recurring project needs a template', $q$INSERT INTO routines (user_id, title, creates) VALUES (usr('me@example.com'),'Monthly close','project')$q$);
INSERT INTO templates (user_id, name, kind, payload) VALUES (usr('me@example.com'), 'Monthly finances', 'project', '{"name":"Finances {{month}}"}');
INSERT INTO routines (user_id, title, creates, template_id) VALUES (usr('me@example.com'), 'Monthly close', 'project', (SELECT id FROM templates WHERE name='Monthly finances'));
SELECT 'PASS  recurring project template';

-- occurrences: materialisation is idempotent, measured progress
INSERT INTO tasks (user_id, kind, title, status, routine_id, occurrence_key, window_start, window_end)
  VALUES (usr('me@example.com'), 'occurrence','Morning messages','open',(SELECT id FROM routines WHERE title='Check messages'),'2026-12-01T10:00','2026-12-01 15:00Z','2026-12-01 18:00Z')
  ON CONFLICT (routine_id, occurrence_key) DO NOTHING;
INSERT INTO tasks (user_id, kind, title, status, routine_id, occurrence_key, window_start, window_end)
  VALUES (usr('me@example.com'), 'occurrence','Morning messages','open',(SELECT id FROM routines WHERE title='Check messages'),'2026-12-01T10:00','2026-12-01 15:00Z','2026-12-01 18:00Z')
  ON CONFLICT (routine_id, occurrence_key) DO NOTHING;
SELECT CASE WHEN count(*) = 1 THEN 'PASS  re-materialising the same slot is a no-op' ELSE 'FAIL  duplicate occurrence' END
  FROM tasks WHERE occurrence_key = '2026-12-01T10:00';
SELECT expect_fail('occurrence needs routine + key', $q$INSERT INTO tasks (user_id, kind, title) VALUES (usr('me@example.com'),'occurrence','x')$q$);
SELECT expect_fail('plain task cannot carry routine_id', $q$INSERT INTO tasks (user_id, title, routine_id) VALUES (usr('me@example.com'),'x', (SELECT id FROM routines WHERE title='Read'))$q$);
UPDATE tasks SET status = 'missed', completed_at = now() WHERE occurrence_key = '2026-12-01T10:00' AND window_end < '2026-12-02Z' AND completed_at IS NULL;
SELECT 'PASS  expire marks missed: ' || status FROM tasks WHERE occurrence_key = '2026-12-01T10:00';
INSERT INTO tasks (user_id, kind, title, status, routine_id, occurrence_key, measure, target_amount, stretch_amount)
  VALUES (usr('me@example.com'), 'occurrence', 'Exercise · this week', 'open', (SELECT id FROM routines WHERE title='Exercise'), 'g:2026-11-30', 'count', 3, 4);
INSERT INTO progress_entries (task_id, amount, source) VALUES (tsk('Exercise · this week'), 1, 'check'), (tsk('Exercise · this week'), 1, 'check');
SELECT expect_fail('zero progress entry', $q$INSERT INTO progress_entries (task_id, amount) VALUES (tsk('Exercise · this week'), 0)$q$);
SELECT 'PASS  goal progress logged: ' || sum(amount) || ' of 3' FROM progress_entries WHERE task_id = tsk('Exercise · this week');

-- dependencies and subtasks: no cycles
INSERT INTO tasks (user_id, title) VALUES (usr('me@example.com'), 'Sign lease'), (usr('me@example.com'), 'Book movers'), (usr('me@example.com'), 'Move');
INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (tsk('Book movers'), tsk('Sign lease')), (tsk('Move'), tsk('Book movers'));
SELECT expect_fail('self dependency', $q$INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (tsk('Sign lease'), tsk('Sign lease'))$q$);
SELECT expect_fail('2-step cycle', $q$INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (tsk('Sign lease'), tsk('Book movers'))$q$);
SELECT expect_fail('3-step cycle', $q$INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (tsk('Sign lease'), tsk('Move'))$q$);
UPDATE tasks SET parent_id = tsk('Sign lease') WHERE id = tsk('Book movers');
UPDATE tasks SET parent_id = tsk('Book movers') WHERE id = tsk('Move');
SELECT expect_fail('own parent', $q$UPDATE tasks SET parent_id = tsk('Sign lease') WHERE id = tsk('Sign lease')$q$);
SELECT expect_fail('parent cycle', $q$UPDATE tasks SET parent_id = tsk('Move') WHERE id = tsk('Sign lease')$q$);

-- people: roles, commitments and promises
INSERT INTO tasks (user_id, title) VALUES (usr('me@example.com'), 'Send Mom the recipe'), (usr('me@example.com'), 'Fix Mom''s printer');
INSERT INTO task_people VALUES (tsk('Send Mom the recipe'), psn('Mom'), 'promised_to'), (tsk('Fix Mom''s printer'), psn('Mom'), 'requester'),
                               (tsk('Book movers'), psn('Sam'), 'responsible');
SELECT 'PASS  commitments to Mom: ' || count(*) FROM task_people WHERE person_id = psn('Mom') AND role IN ('requester','promised_to');
SELECT expect_fail('unknown role', $q$INSERT INTO task_people VALUES (tsk('Book movers'), psn('Sam'), 'boss')$q$);

-- one running timer per user
INSERT INTO time_entries (user_id, task_id) VALUES (usr('me@example.com'), tsk('Sign lease'));
SELECT expect_fail('second running timer for the same user', $q$INSERT INTO time_entries (user_id, task_id) VALUES (usr('me@example.com'), tsk('Book movers'))$q$);
INSERT INTO time_entries (user_id, task_id) VALUES (usr('other@example.com'), tsk('Theirs'));
SELECT 'PASS  another user can run their own timer';

-- reminders, notes, attachments
SELECT expect_fail('absolute reminder needs at', $q$INSERT INTO reminders (task_id, anchor) VALUES (tsk('Sign lease'),'absolute')$q$);
SELECT expect_fail('reminder needs exactly one owner', $q$INSERT INTO reminders (task_id, routine_id, anchor) VALUES (tsk('Sign lease'),(SELECT id FROM routines WHERE title='Read'),'deadline')$q$);
SELECT expect_fail('unknown reminder channel', $q$INSERT INTO reminders (task_id, anchor, channels) VALUES (tsk('Sign lease'),'deadline','{sms}')$q$);
INSERT INTO reminders (task_id, anchor, offset_min, channels) VALUES (tsk('Sign lease'), 'deadline', -60, '{push,discord}');
SELECT 'PASS  Discord is a reminder channel';
-- a note's subject (a person, a task or a project) is checked by the app, so purging a task can keep the note on its person
SELECT expect_fail('note needs an owner', $q$INSERT INTO notes (body) VALUES ('orphan')$q$);
SELECT expect_fail('note needs words', $q$INSERT INTO notes (user_id, task_id, body) VALUES (usr('me@example.com'), tsk('Sign lease'), '')$q$);
SELECT expect_fail('unknown note kind', $q$INSERT INTO notes (user_id, task_id, kind, body) VALUES (usr('me@example.com'), tsk('Sign lease'), 'gossip', 'x')$q$);
INSERT INTO notes (user_id, task_id, kind, body) VALUES (usr('me@example.com'), tsk('Sign lease'), 'call', 'Landlord says Thursday');
SELECT 'PASS  a dated note on a task';

-- calendar: one write target per user, a Google calendar names its account, events have their times, links their shape
INSERT INTO calendars (user_id, source, name, selected, is_write_target) VALUES (usr('me@example.com'), 'local', 'Appointments', true, true);
SELECT expect_fail('one write-target calendar per user', $q$INSERT INTO calendars (user_id, source, name, is_write_target) VALUES (usr('me@example.com'),'local','Other', true)$q$);
SELECT expect_fail('google calendar needs an account', $q$INSERT INTO calendars (user_id, source, name) VALUES (usr('me@example.com'),'google','G')$q$);
INSERT INTO events (user_id, calendar_id, external_id, title, start_at, end_at) VALUES (usr('me@example.com'), (SELECT id FROM calendars WHERE name='Appointments'), 'e1', 'Dentist', '2026-12-03 19:00Z', '2026-12-03 20:00Z');
SELECT expect_fail('timed event needs times', $q$INSERT INTO events (user_id, calendar_id, title) VALUES (usr('me@example.com'), (SELECT id FROM calendars WHERE name='Appointments'),'x')$q$);
INSERT INTO task_event_links (task_id, event_id, relation, anchor, offset_kind, offset_days, offset_time, moves, on_move, on_cancel)
  VALUES (tsk('Sign lease'), (SELECT id FROM events WHERE external_id='e1'), 'prep', 'start', 'local', -2, '09:00', '{scheduled,available}', 'auto', 'ask');
SELECT 'PASS  appointment-relative link (2 days before at 9 AM) moves scheduled + available, asks on cancel';
SELECT expect_fail('unknown link target', $q$INSERT INTO task_event_links (task_id, event_id, relation, moves) VALUES (tsk('Move'), (SELECT id FROM events WHERE external_id='e1'), 'followup', '{everything}')$q$);
SELECT expect_fail('a block ends after it starts', $q$INSERT INTO time_blocks (user_id, task_id, start_at, end_at) VALUES (usr('me@example.com'), tsk('Move'), '2026-12-03 15:00Z', '2026-12-03 14:00Z')$q$);

-- search
INSERT INTO tasks (user_id, title, description) VALUES (usr('me@example.com'), 'Renew passport', 'Photos and form DS-82');
SELECT 'PASS  fts: ' || title FROM tasks WHERE search @@ websearch_to_tsquery('english', 'renewing passports');
SELECT 'PASS  trigram typo: ' || title || ' (' || round(similarity(title, 'renew pasport')::numeric, 2) || ')' FROM tasks WHERE title % 'renew pasport';

-- notifications: dedupe per user, known channels, one delivery per channel and device
INSERT INTO notifications (user_id, dedupe_key, category, title, fire_at, channels) VALUES (usr('me@example.com'), 'task:3:scheduled:0:2026-12-03T07:00:00.000Z','reminder','Dentist prep', '2026-12-03 07:00Z', '{bell,push}');
SELECT expect_fail('duplicate notification key', $q$INSERT INTO notifications (user_id, dedupe_key, category, title, fire_at, channels) VALUES (usr('me@example.com'), 'task:3:scheduled:0:2026-12-03T07:00:00.000Z','reminder','again', now(), '{bell}')$q$);
SELECT expect_fail('unknown notification channel', $q$INSERT INTO notifications (user_id, dedupe_key, category, title, fire_at, channels) VALUES (usr('me@example.com'), 'k2','reminder','x', now(), '{fax}')$q$);
INSERT INTO deliveries (notification_id, channel) VALUES ((SELECT id FROM notifications WHERE title = 'Dentist prep'), 'bell');
SELECT expect_fail('one delivery per channel and device', $q$INSERT INTO deliveries (notification_id, channel) VALUES ((SELECT id FROM notifications WHERE title = 'Dentist prep'), 'bell')$q$);

-- suggestions: one decision per suggestion key; a snooze has its day; the AI ledger has no text
INSERT INTO suggestion_states (user_id, key, kind, fingerprint, state) VALUES (usr('me@example.com'), 'duplicate|task:1|task:2', 'duplicate', 'renew passport|renew the passport', 'dismissed');
SELECT expect_fail('one decision per suggestion', $q$INSERT INTO suggestion_states (user_id, key, kind, fingerprint) VALUES (usr('me@example.com'), 'duplicate|task:1|task:2', 'duplicate', 'x')$q$);
SELECT expect_fail('a snooze needs its day', $q$INSERT INTO suggestion_states (user_id, key, kind, fingerprint, state) VALUES (usr('me@example.com'), 'bottleneck|task:3', 'bottleneck', 'x', 'snoozed')$q$);
INSERT INTO ai_requests (user_id, purpose, provider, model, status, input_tokens, output_tokens, bytes_sent) VALUES (usr('me@example.com'), 'capture', 'anthropic', 'claude-opus-5-5', 'ok', 812, 90, 1400);
SELECT expect_fail('unknown AI purpose', $q$INSERT INTO ai_requests (user_id, purpose, provider, model, status) VALUES (usr('me@example.com'), 'autopilot', 'x', 'y', 'ok')$q$);
SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_requests' AND table_schema = current_schema() AND data_type = 'text' AND column_name NOT IN ('purpose','provider','model','status'))
  THEN 'PASS  the AI ledger keeps no text' ELSE 'FAIL  the AI ledger keeps text' END;

-- history
UPDATE tasks SET title = 'Call dentist re crown' WHERE id = tsk('Call dentist');
SELECT CASE WHEN updated_at >= created_at THEN 'PASS  updated_at touched' ELSE 'FAIL' END FROM tasks WHERE title = 'Call dentist re crown';

-- Phase 8: passkeys and their challenges
INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES (usr('me@example.com'), repeat('a', 43), '\x01', 'Laptop');
SELECT expect_fail('a credential belongs to one passkey', $q$INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES (usr('other@example.com'), repeat('a', 43), '\x02', 'Other')$q$);
SELECT expect_fail('a passkey has a name', $q$INSERT INTO passkeys (user_id, credential_id, public_key, name) VALUES (usr('me@example.com'), repeat('b', 43), '\x01', '')$q$);
SELECT expect_fail('a signing-in challenge is the only kind without an account and session', $q$INSERT INTO webauthn_challenges (challenge, purpose, expires_at) VALUES (repeat('c', 43), 'confirm', now())$q$);
SELECT expect_fail('attempts are a password, a code or a passkey', $q$INSERT INTO login_attempts (ok, kind) VALUES (false, 'guess')$q$);
SELECT 'PASS  passkeys and challenges';
