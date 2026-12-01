// Phase 2: routines (docs/recurrence.md). A routine is a definition; its
// schedule lives in versioned rules (a "this and future" edit closes one version
// and opens the next; a temporary exception is an override version). Each
// occurrence, once it exists, is a row in `tasks` (kind 'occurrence') keyed by
// (routine_id, occurrence_key), which is what makes materialising idempotent.
// Also: timers (time_entries) and progress toward measured occurrences.
export default /* sql */ `
CREATE TABLE IF NOT EXISTS routine_groups (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id          bigserial PRIMARY KEY,
  client_key  uuid,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  color       text,
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  UNIQUE (user_id, client_key)
);
CREATE TRIGGER routine_groups_touch BEFORE UPDATE ON routine_groups FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE IF NOT EXISTS routines (
  user_id               bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id                    bigserial PRIMARY KEY,
  client_key            uuid,
  title                 text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  description           text NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  group_id              bigint REFERENCES routine_groups(id) ON DELETE SET NULL,
  area_id               bigint REFERENCES areas(id) ON DELETE SET NULL,
  project_id            bigint REFERENCES projects(id) ON DELETE SET NULL,
  preset                text NOT NULL DEFAULT 'custom'
                        CHECK (preset IN ('communication','chore','bill','maintenance','habit','work','admin','custom')),
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended')),
  priority              text NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent','high','normal','low')),
  necessity             text NOT NULL DEFAULT 'must' CHECK (necessity IN ('must','optional')),
  channel               text CHECK (channel IN ('text','imessage','whatsapp','email','call','discord','other')),
  missed_policy         text NOT NULL DEFAULT 'expire' CHECK (missed_policy IN ('expire','carry_one','carry_each','shift')),
  -- copied onto each occurrence as it materialises: {"checklist":["…"],"tags":["…"],"people":[{"personId":1,"role":"involved"}]}
  template              jsonb NOT NULL DEFAULT '{}',
  estimate_min          integer CHECK (estimate_min >= 0),
  materialized_through  timestamptz,           -- every slot whose window starts by then exists as a row
  last_completed_at     timestamptz,
  rank                  text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz,
  version               integer NOT NULL DEFAULT 1,
  UNIQUE (user_id, client_key)
);
CREATE INDEX IF NOT EXISTS routines_active ON routines (user_id) WHERE deleted_at IS NULL AND status = 'active';
CREATE INDEX IF NOT EXISTS routines_sync ON routines (user_id, updated_at);
CREATE OR REPLACE FUNCTION touch_routine() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('ash.restoring', true) = 'on' THEN RETURN NEW; END IF;
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER routines_touch BEFORE UPDATE ON routines FOR EACH ROW EXECUTE FUNCTION touch_routine();

-- A routine's schedule, versioned: [effective_from, effective_until) in a
-- base or override layer. The rule itself (shared/recurrence/rule.ts RuleSpec)
-- is validated by the app and stored whole.
CREATE TABLE IF NOT EXISTS routine_rules (
  id               bigserial PRIMARY KEY,
  routine_id       bigint NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  client_key       uuid,
  layer            text NOT NULL DEFAULT 'base' CHECK (layer IN ('base','override')),
  effective_from   date NOT NULL,
  effective_until  date,                       -- exclusive; null = open-ended
  spec             jsonb NOT NULL CHECK (spec ? 'mode' AND spec ? 'startDate'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  CHECK (effective_until IS NULL OR effective_until > effective_from),
  CHECK (layer = 'base' OR effective_until IS NOT NULL),     -- exceptions are always temporary
  UNIQUE (routine_id, client_key)
);
CREATE INDEX IF NOT EXISTS routine_rules_routine ON routine_rules (routine_id, effective_from) WHERE deleted_at IS NULL;
CREATE TRIGGER routine_rules_touch BEFORE UPDATE ON routine_rules FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Pauses: one routine, a group, or everything (Away Mode). ends_on 9999-12-31
-- means "until I resume". Away Mode can keep some routines going (bills).
CREATE TABLE IF NOT EXISTS routine_pauses (
  user_id          bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id               bigserial PRIMARY KEY,
  client_key       uuid,
  routine_id       bigint REFERENCES routines(id) ON DELETE CASCADE,
  group_id         bigint REFERENCES routine_groups(id) ON DELETE CASCADE,
  starts_on        date NOT NULL,
  ends_on          date NOT NULL,              -- inclusive
  reason           text NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  except_routines  bigint[] NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  CHECK (ends_on >= starts_on),
  CHECK (routine_id IS NULL OR group_id IS NULL),
  UNIQUE (user_id, client_key)
);
CREATE INDEX IF NOT EXISTS routine_pauses_user ON routine_pauses (user_id, starts_on, ends_on) WHERE deleted_at IS NULL;
CREATE TRIGGER routine_pauses_touch BEFORE UPDATE ON routine_pauses FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- a rule or a pause changing counts as its routine changing (so sync sends the routine whole)
CREATE OR REPLACE FUNCTION touch_parent_routine() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('ash.restoring', true) = 'on' THEN RETURN NULL; END IF;
  UPDATE routines SET updated_at = now() WHERE id = (CASE WHEN TG_OP = 'DELETE' THEN OLD.routine_id ELSE NEW.routine_id END);
  RETURN NULL;
END $$;
CREATE TRIGGER routine_rules_parent AFTER INSERT OR UPDATE OR DELETE ON routine_rules FOR EACH ROW EXECUTE FUNCTION touch_parent_routine();

-- occurrences: the links the tasks table was waiting for, the slot's label, and
-- whether this one occurrence was edited on its own (then schedule edits leave it alone)
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS slot_label text CHECK (length(slot_label) <= 60);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS detached boolean NOT NULL DEFAULT false;
ALTER TABLE tasks ADD CONSTRAINT tasks_routine_fk FOREIGN KEY (routine_id) REFERENCES routines(id) ON DELETE CASCADE;
ALTER TABLE tasks ADD CONSTRAINT tasks_rule_fk FOREIGN KEY (rule_id) REFERENCES routine_rules(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS tasks_open_occurrences ON tasks (user_id, window_end) WHERE kind = 'occurrence' AND completed_at IS NULL AND deleted_at IS NULL;

-- Timers: one running per person at a time.
CREATE TABLE IF NOT EXISTS time_entries (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  started_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz,
  source      text NOT NULL DEFAULT 'timer' CHECK (source IN ('timer','manual')),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS time_entries_one_running ON time_entries (user_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS time_entries_task ON time_entries (task_id);

-- Progress toward a measured occurrence: +1, minutes (also from timers), or an amount. Negative corrects.
CREATE TABLE IF NOT EXISTS progress_entries (
  id          bigserial PRIMARY KEY,
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  amount      numeric NOT NULL CHECK (amount <> 0),
  at          timestamptz NOT NULL DEFAULT now(),
  source      text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','timer','check','import')),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  deleted_at  timestamptz                       -- undone (Undo removes the entry and its effect together)
);
CREATE INDEX IF NOT EXISTS progress_entries_task ON progress_entries (task_id, at);
CREATE TRIGGER progress_entries_parent AFTER INSERT OR UPDATE OR DELETE ON progress_entries FOR EACH ROW EXECUTE FUNCTION touch_parent_task();
`;
