// Phase 1: tasks and what hangs off them (checklists, dependencies, people,
// tags). Routine and occurrence columns are here already (docs/schema.sql), so
// Phase 2 only adds the routine tables and their foreign keys. Any change to a
// task's children touches the task, so sync can treat a task and its children
// as one record.

export default /* sql */ `
CREATE TABLE tasks (
  id                   bigserial PRIMARY KEY,
  user_id              bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind                 text NOT NULL DEFAULT 'task' CHECK (kind IN ('task','milestone','occurrence')),
  title                text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  description          text NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  status               text NOT NULL DEFAULT 'inbox'
                       CHECK (status IN ('inbox','open','in_progress','waiting','someday','done','skipped','canceled','missed')),
  priority             text NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent','high','normal','low')),
  necessity            text CHECK (necessity IN ('must','optional')),
  channel              text CHECK (channel IN ('text','imessage','whatsapp','email','call','discord','other')),
  parent_id            bigint REFERENCES tasks(id) ON DELETE CASCADE,
  project_id           bigint REFERENCES projects(id) ON DELETE SET NULL,
  section_id           bigint REFERENCES project_sections(id) ON DELETE SET NULL,
  area_id              bigint REFERENCES areas(id) ON DELETE SET NULL,
  scheduled_date       date,
  scheduled_time       time,
  scheduled_tz         text,
  scheduled_at         timestamptz,
  duration_min         integer CHECK (duration_min > 0 AND duration_min <= 1440),
  deadline_date        date,
  deadline_time        time,
  deadline_tz          text,
  deadline_at          timestamptz,
  available_date       date,
  available_time       time,
  available_tz         text,
  available_at         timestamptz,
  estimate_min         integer CHECK (estimate_min >= 0 AND estimate_min <= 10000),
  actual_min           integer CHECK (actual_min >= 0),
  energy               text CHECK (energy IN ('low','medium','high')),
  waiting_since        timestamptz,
  waiting_for          text CHECK (length(waiting_for) <= 200),
  expected_by          date,
  follow_up_every_days integer CHECK (follow_up_every_days > 0),
  next_follow_up_at    timestamptz,
  blocked_note         text CHECK (length(blocked_note) <= 500),
  routine_id           bigint,
  rule_id              bigint,
  occurrence_key       text,
  window_start         timestamptz,
  window_end           timestamptz,
  carried_into_id      bigint REFERENCES tasks(id) ON DELETE SET NULL,
  missed_count         integer NOT NULL DEFAULT 0 CHECK (missed_count >= 0),
  measure              text NOT NULL DEFAULT 'check' CHECK (measure IN ('check','count','duration','quantity')),
  target_amount        numeric CHECK (target_amount > 0),
  stretch_amount       numeric,
  progress_amount      numeric NOT NULL DEFAULT 0 CHECK (progress_amount >= 0),
  unit                 text,
  spawned_project_id   bigint REFERENCES projects(id) ON DELETE SET NULL,
  completed_at         timestamptz,
  outcome              text,
  times_postponed      integer NOT NULL DEFAULT 0 CHECK (times_postponed >= 0),
  rank                 text COLLATE "C" NOT NULL DEFAULT 'm',
  source               text NOT NULL DEFAULT 'manual'
                       CHECK (source IN ('manual','quick_add','bulk','api','share','email','ai','routine','template','import','automation','calendar')),
  source_ref           text,
  idempotency_key      uuid,
  search               tsvector GENERATED ALWAYS AS (
                         setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
                         setweight(to_tsvector('english', coalesce(description, '')), 'B')) STORED,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  deleted_at           timestamptz,
  version              integer NOT NULL DEFAULT 1,
  CHECK (kind <> 'occurrence' OR (routine_id IS NOT NULL AND occurrence_key IS NOT NULL)),
  CHECK (kind =  'occurrence' OR routine_id IS NULL),
  CHECK (status <> 'missed' OR kind = 'occurrence'),
  CHECK (parent_id IS NULL OR parent_id <> id),
  CHECK (scheduled_time IS NULL OR scheduled_date IS NOT NULL),
  CHECK (deadline_time  IS NULL OR deadline_date  IS NOT NULL),
  CHECK (available_time IS NULL OR available_date IS NOT NULL),
  CHECK (measure = 'check' OR target_amount IS NOT NULL),
  CHECK (window_end IS NULL OR window_start IS NULL OR window_end > window_start),
  CHECK ((status IN ('done','skipped','canceled','missed')) = (completed_at IS NOT NULL)),
  UNIQUE (routine_id, occurrence_key),
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX tasks_sync          ON tasks (user_id, updated_at);
CREATE INDEX tasks_live_by_date  ON tasks (user_id, scheduled_date) WHERE deleted_at IS NULL AND completed_at IS NULL;
CREATE INDEX tasks_live_deadline ON tasks (user_id, deadline_at) WHERE deleted_at IS NULL AND completed_at IS NULL AND deadline_at IS NOT NULL;
CREATE INDEX tasks_project       ON tasks (project_id, section_id, rank) WHERE deleted_at IS NULL;
CREATE INDEX tasks_parent        ON tasks (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX tasks_completed     ON tasks (user_id, completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX tasks_deleted       ON tasks (user_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX tasks_search        ON tasks USING gin (search);
CREATE INDEX tasks_title_trgm    ON tasks USING gin (title gin_trgm_ops);

-- updated_at and version move together on every change
CREATE OR REPLACE FUNCTION touch_task() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('ash.restoring', true) = 'on' THEN RETURN NEW; END IF;
  NEW.updated_at := now(); NEW.version := OLD.version + 1; RETURN NEW;
END $$;
CREATE TRIGGER tasks_touch BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION touch_task();

CREATE OR REPLACE FUNCTION prevent_parent_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('tasks.parent_id'));
  IF EXISTS (
    WITH RECURSIVE up(id, parent_id) AS (
      SELECT id, parent_id FROM tasks WHERE id = NEW.parent_id
      UNION ALL
      SELECT t.id, t.parent_id FROM tasks t JOIN up ON t.id = up.parent_id
    ) CYCLE id SET is_cycle USING path
    SELECT 1 FROM up WHERE id = NEW.id
  ) THEN
    RAISE EXCEPTION 'task % cannot be a subtask of its own subtask %', NEW.id, NEW.parent_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_parent_cycle BEFORE INSERT OR UPDATE OF parent_id ON tasks FOR EACH ROW EXECUTE FUNCTION prevent_parent_cycle();

CREATE TABLE checklist_items (
  id          bigserial PRIMARY KEY,
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  client_key  uuid,
  text        text NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
  done_at     timestamptz,
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  UNIQUE (task_id, client_key)
);
CREATE INDEX checklist_items_task ON checklist_items (task_id, rank);
CREATE TRIGGER checklist_items_touch BEFORE UPDATE ON checklist_items FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE task_dependencies (
  task_id        bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id  bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  lag_min        integer NOT NULL DEFAULT 0 CHECK (lag_min >= 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, depends_on_id),
  CHECK (task_id <> depends_on_id)
);
CREATE INDEX task_dependencies_reverse ON task_dependencies (depends_on_id);

CREATE OR REPLACE FUNCTION prevent_dependency_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('task_dependencies'));
  IF EXISTS (
    WITH RECURSIVE reach(id) AS (
      SELECT depends_on_id FROM task_dependencies WHERE task_id = NEW.depends_on_id
      UNION
      SELECT d.depends_on_id FROM task_dependencies d JOIN reach r ON d.task_id = r.id
    )
    SELECT 1 FROM reach WHERE id = NEW.task_id
  ) OR NEW.depends_on_id = NEW.task_id THEN
    RAISE EXCEPTION 'dependency % → % would create a cycle', NEW.task_id, NEW.depends_on_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_dependencies_cycle BEFORE INSERT OR UPDATE ON task_dependencies FOR EACH ROW EXECUTE FUNCTION prevent_dependency_cycle();

CREATE TABLE task_people (
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  person_id   bigint NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('requester','promised_to','responsible','involved','waiting_on')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, person_id, role)
);
CREATE INDEX task_people_person ON task_people (person_id, role);

CREATE TABLE task_tags (
  task_id  bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tag_id   bigint NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, tag_id)
);
CREATE INDEX task_tags_tag ON task_tags (tag_id);

-- a change to any of a task's children touches the task (so sync sends the whole record)
CREATE OR REPLACE FUNCTION touch_parent_task() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('ash.restoring', true) = 'on' THEN RETURN NULL; END IF;
  UPDATE tasks SET updated_at = now() WHERE id = (CASE WHEN TG_OP = 'DELETE' THEN OLD.task_id ELSE NEW.task_id END);
  RETURN NULL;
END $$;
CREATE TRIGGER checklist_items_parent AFTER INSERT OR UPDATE OR DELETE ON checklist_items FOR EACH ROW EXECUTE FUNCTION touch_parent_task();
CREATE TRIGGER task_dependencies_parent AFTER INSERT OR DELETE ON task_dependencies FOR EACH ROW EXECUTE FUNCTION touch_parent_task();
CREATE TRIGGER task_people_parent AFTER INSERT OR DELETE ON task_people FOR EACH ROW EXECUTE FUNCTION touch_parent_task();
CREATE TRIGGER task_tags_parent AFTER INSERT OR DELETE ON task_tags FOR EACH ROW EXECUTE FUNCTION touch_parent_task();
`;
