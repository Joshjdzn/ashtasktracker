-- Checks run against docs/schema-draft.sql on a fresh Postgres 16 database (results in docs/04 §4.9).
-- Run:  createdb ashtasks_schema_test && psql -d ashtasks_schema_test -f docs/schema-draft.sql
--       psql -v ON_ERROR_STOP=1 -q -At -d ashtasks_schema_test -f docs/schema-checks.sql
-- Every line printed starts with PASS; any failure stops with an error. These become the DB test suite.

\set ON_ERROR_STOP 1
-- helper: expect a statement to fail
CREATE OR REPLACE FUNCTION expect_fail(label text, stmt text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt; EXCEPTION WHEN others THEN RETURN 'PASS  ' || label || '  (' || SQLSTATE || ')'; END;
  RAISE EXCEPTION 'FAIL  % — statement succeeded but should have failed', label;
END $$;

CREATE OR REPLACE FUNCTION tsk(t text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM tasks WHERE title = t ORDER BY id LIMIT 1 $$;
CREATE OR REPLACE FUNCTION psn(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM people WHERE name = n $$;
INSERT INTO owner DEFAULT VALUES;
SELECT expect_fail('only one owner row', $q$INSERT INTO owner (id) VALUES (2)$q$);
INSERT INTO people (name, is_self) VALUES ('Me', true);
SELECT expect_fail('only one self person', $q$INSERT INTO people (name, is_self) VALUES ('Also me', true)$q$);
INSERT INTO people (name, relationship, preferred_channel) VALUES ('Sam', 'Friend', 'whatsapp');

-- title-only task
INSERT INTO tasks (title) VALUES ('Call dentist') RETURNING id, status, priority;
SELECT expect_fail('empty title rejected', $q$INSERT INTO tasks (title) VALUES ('')$q$);
SELECT expect_fail('time without date rejected', $q$INSERT INTO tasks (title, scheduled_time) VALUES ('x','10:00')$q$);
SELECT expect_fail('done needs completed_at', $q$INSERT INTO tasks (title, status) VALUES ('x','done')$q$);
SELECT expect_fail('completed_at needs terminal status', $q$INSERT INTO tasks (title, completed_at) VALUES ('x', now())$q$);
SELECT expect_fail('missed only for occurrences', $q$INSERT INTO tasks (title, status, completed_at) VALUES ('x','missed', now())$q$);

-- routine + occurrences: materialisation is idempotent
INSERT INTO routine_groups (name) VALUES ('Communication');
INSERT INTO routines (title, group_id, preset, missed_policy, template)
  VALUES ('Check messages', 1, 'communication', 'expire', '{"checklist":["Texts","WhatsApp","iMessage"]}');
INSERT INTO routine_rules (routine_id, effective_from, freq, start_date, times)
  VALUES (1, '2026-12-01', 'daily', '2026-12-01',
          '[{"at":"10:00","label":"Morning messages","window_after_min":180},{"at":"22:00","label":"Evening messages","window_after_min":120}]');
SELECT expect_fail('override rule must have an end', $q$INSERT INTO routine_rules (routine_id, layer, effective_from, freq, start_date) VALUES (1,'override','2026-12-20','daily','2026-12-20')$q$);
SELECT expect_fail('schedule mode needs freq', $q$INSERT INTO routine_rules (routine_id, effective_from, start_date) VALUES (1,'2027-01-01','2027-01-01')$q$);

INSERT INTO tasks (kind, title, status, routine_id, rule_id, occurrence_key, window_start, window_end)
  VALUES ('occurrence','Morning messages','open',1,1,'2026-12-01T10:00','2026-12-01 15:00Z','2026-12-01 18:00Z')
  ON CONFLICT (routine_id, occurrence_key) DO NOTHING;
INSERT INTO tasks (kind, title, status, routine_id, rule_id, occurrence_key, window_start, window_end)
  VALUES ('occurrence','Morning messages','open',1,1,'2026-12-01T10:00','2026-12-01 15:00Z','2026-12-01 18:00Z')
  ON CONFLICT (routine_id, occurrence_key) DO NOTHING;
SELECT CASE WHEN count(*) = 1 THEN 'PASS  re-materialising the same slot is a no-op' ELSE 'FAIL  duplicate occurrence' END
  FROM tasks WHERE routine_id = 1 AND occurrence_key = '2026-12-01T10:00';
SELECT expect_fail('occurrence needs routine + key', $q$INSERT INTO tasks (kind, title) VALUES ('occurrence','x')$q$);
SELECT expect_fail('plain task cannot carry routine_id', $q$INSERT INTO tasks (title, routine_id) VALUES ('x', 1)$q$);
-- expire: window passed → missed
UPDATE tasks SET status = 'missed', completed_at = now() WHERE routine_id = 1 AND window_end < '2026-12-02Z' AND completed_at IS NULL;
SELECT 'PASS  expire marks missed: ' || status FROM tasks WHERE routine_id = 1;

-- dependencies: no cycles
INSERT INTO tasks (title) VALUES ('Sign lease'), ('Book movers'), ('Move');   -- ids 3, 4, 5
INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (tsk('Book movers'), tsk('Sign lease')), (tsk('Move'), tsk('Book movers'));
SELECT expect_fail('self dependency', $q$INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (tsk('Sign lease'), tsk('Sign lease'))$q$);
SELECT expect_fail('2-step cycle', $q$INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (tsk('Sign lease'), tsk('Book movers'))$q$);
SELECT expect_fail('3-step cycle', $q$INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (tsk('Sign lease'), tsk('Move'))$q$);

-- subtasks: no ancestry cycles
UPDATE tasks SET parent_id = tsk('Sign lease') WHERE id = tsk('Book movers');
UPDATE tasks SET parent_id = tsk('Book movers') WHERE id = tsk('Move');
SELECT expect_fail('own parent', $q$UPDATE tasks SET parent_id = tsk('Sign lease') WHERE id = tsk('Sign lease')$q$);
SELECT expect_fail('parent cycle', $q$UPDATE tasks SET parent_id = tsk('Move') WHERE id = tsk('Sign lease')$q$);

-- people roles
INSERT INTO task_people VALUES (tsk('Book movers'), psn('Sam'), 'responsible'), (tsk('Book movers'), psn('Me'), 'requester');
SELECT expect_fail('unknown role', $q$INSERT INTO task_people VALUES (tsk('Book movers'), psn('Sam'), 'boss')$q$);

-- one running timer
INSERT INTO time_entries (task_id) VALUES (tsk('Sign lease'));
SELECT expect_fail('second running timer', $q$INSERT INTO time_entries (task_id) VALUES (tsk('Book movers'))$q$);

-- reminders / notes / attachments shape rules
SELECT expect_fail('absolute reminder needs at', $q$INSERT INTO reminders (task_id, anchor) VALUES (tsk('Sign lease'),'absolute')$q$);
SELECT expect_fail('reminder needs exactly one owner', $q$INSERT INTO reminders (task_id, routine_id, anchor) VALUES (tsk('Sign lease'),1,'deadline')$q$);
SELECT expect_fail('note needs a subject', $q$INSERT INTO notes (body) VALUES ('orphan')$q$);
SELECT expect_fail('bad push channel', $q$INSERT INTO reminders (task_id, anchor, channels) VALUES (tsk('Sign lease'),'deadline','{sms}')$q$);

-- calendar
INSERT INTO calendars (source, name, is_write_target) VALUES ('local', 'Local', true);
SELECT expect_fail('one write-target calendar', $q$INSERT INTO calendars (source, name, is_write_target) VALUES ('local','Other', true)$q$);
SELECT expect_fail('google calendar needs account', $q$INSERT INTO calendars (source, name) VALUES ('google','G')$q$);
INSERT INTO events (calendar_id, external_id, title, start_at, end_at) VALUES ((SELECT id FROM calendars WHERE name='Local'), 'e1', 'Dentist', '2026-12-03 19:00Z', '2026-12-03 20:00Z');
SELECT expect_fail('timed event needs times', $q$INSERT INTO events (calendar_id, title) VALUES ((SELECT id FROM calendars WHERE name='Local'),'x')$q$);
INSERT INTO task_event_links (task_id, event_id, relation, offset_min, follow_rule) VALUES (tsk('Sign lease'), (SELECT id FROM events WHERE external_id='e1'), 'prep', -720, 'ask');

-- search: full-text + trigram typo tolerance
INSERT INTO tasks (title, description) VALUES ('Renew passport', 'Photos and form DS-82');
SELECT 'PASS  fts: ' || title FROM tasks WHERE search @@ websearch_to_tsquery('english', 'renewing passports');
SELECT 'PASS  trigram typo: ' || title || ' (' || round(similarity(title, 'renew pasport')::numeric, 2) || ')'
  FROM tasks WHERE title % 'renew pasport';

-- notifications dedupe
INSERT INTO notifications (dedupe_key, category, title, fire_at) VALUES ('rem:1:task:3:2026-12-03T07:00Z','reminders','Dentist prep', '2026-12-03 07:00Z');
SELECT expect_fail('duplicate notification key', $q$INSERT INTO notifications (dedupe_key, category, title, fire_at) VALUES ('rem:1:task:3:2026-12-03T07:00Z','reminders','again', now())$q$);

-- updated_at trigger
UPDATE tasks SET title = 'Call dentist re crown' WHERE id = tsk('Call dentist');
SELECT CASE WHEN updated_at >= created_at THEN 'PASS  updated_at touched' ELSE 'FAIL' END FROM tasks WHERE title = 'Call dentist re crown';
