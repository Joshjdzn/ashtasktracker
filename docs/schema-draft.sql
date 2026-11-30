-- ════════════════════════════════════════════════════════════════════════════
-- ash/tasks: draft schema (Postgres 16)
--
-- The complete intended data model, written as one file so it can be read
-- and validated as a whole (docs/04-data-model.md explains it). When
-- implementation starts it is split into numbered, additive migrations under
-- src/db/migrations/ (the ecosystem convention). This file is not run by the app.
--
-- Conventions
--   · Instants are timestamptz (UTC). Civil dates are `date`, and wall-clock
--     times are `time`, interpreted in a named IANA zone column or the
--     owner's current zone.
--   · Enumerations are text + CHECK. Adding a value is an additive migration
--     (drop and re-add the CHECK), unlike Postgres enums.
--   · Manual ordering uses fractional-index text keys (`rank`, COLLATE "C").
--   · Soft delete is `deleted_at`. Trash is purged after 30 days by a job.
--   · Optimistic locking: `version`, bumped by every UPDATE … WHERE version = $n.
-- ════════════════════════════════════════════════════════════════════════════

CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- fuzzy search + duplicate detection

CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ── Owner, security, settings ──────────────────────────────────────────────

CREATE TABLE owner (
  id                  smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),   -- exactly one owner
  display_name        text NOT NULL DEFAULT '',
  password_hash       text,                     -- scrypt, base64; null until set (env password used)
  password_salt       text,
  password_changed_at timestamptz,
  totp_secret_sealed  text,                     -- sealed with SESSION_SECRET (db/secrets.ts)
  totp_enabled_at     timestamptz,
  recovery_codes      jsonb NOT NULL DEFAULT '[]',   -- scrypt hashes, each single-use
  home_tz             text NOT NULL DEFAULT 'America/New_York',
  current_tz          text NOT NULL DEFAULT 'America/New_York',   -- floating routines follow this
  week_start          smallint NOT NULL DEFAULT 1 CHECK (week_start BETWEEN 0 AND 6), -- 0 = Sunday
  day_rollover        time NOT NULL DEFAULT '04:00',               -- the logical day starts here
  working_hours       jsonb NOT NULL DEFAULT '{"1":["09:00","18:00"],"2":["09:00","18:00"],"3":["09:00","18:00"],"4":["09:00","18:00"],"5":["09:00","18:00"]}',
  daily_capacity_min  integer NOT NULL DEFAULT 360 CHECK (daily_capacity_min BETWEEN 0 AND 1440),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER owner_touch BEFORE UPDATE ON owner FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash    bytea NOT NULL UNIQUE,          -- sha256 of the cookie value; the value itself is never stored
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  mfa_at        timestamptz,                    -- when the second factor was passed
  user_agent    text NOT NULL DEFAULT '',
  ip            inet,
  revoked_at    timestamptz
);
CREATE INDEX sessions_live ON sessions (expires_at) WHERE revoked_at IS NULL;

CREATE TABLE login_attempts (
  id  bigserial PRIMARY KEY,
  at  timestamptz NOT NULL DEFAULT now(),
  ip  inet,
  ok  boolean NOT NULL
);
CREATE INDEX login_attempts_recent ON login_attempts (at);

CREATE TABLE api_tokens (
  id            bigserial PRIMARY KEY,
  name          text NOT NULL,                  -- "iPhone Shortcut"
  prefix        text NOT NULL,                  -- first characters, shown in Settings
  token_hash    bytea NOT NULL UNIQUE,
  scopes        text[] NOT NULL DEFAULT '{capture}' CHECK (scopes <@ ARRAY['capture','read','write','backup']::text[]),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  expires_at    timestamptz,
  revoked_at    timestamptz
);

CREATE TABLE app_settings (                     -- navigation, defaults, notification prefs, sealed keys
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  secret      boolean NOT NULL DEFAULT false,   -- value is a sealed string; never sent to a page
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ── Organisation: areas, projects, people, tags, places, fields ────────────

CREATE TABLE areas (
  id                 bigserial PRIMARY KEY,
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  color              text NOT NULL DEFAULT '#4A5CD4',
  icon               text,
  description        text NOT NULL DEFAULT '',
  standard           text NOT NULL DEFAULT '',  -- "what good looks like here"
  review_every_days  integer CHECK (review_every_days > 0),
  last_reviewed_at   timestamptz,
  rank               text COLLATE "C" NOT NULL DEFAULT 'm',
  archived_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz,
  version            integer NOT NULL DEFAULT 1
);
CREATE TRIGGER areas_touch BEFORE UPDATE ON areas FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE projects (
  id                bigserial PRIMARY KEY,
  area_id           bigint REFERENCES areas(id) ON DELETE SET NULL,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  outcome           text NOT NULL DEFAULT '',   -- completion criteria
  description       text NOT NULL DEFAULT '',
  status            text NOT NULL DEFAULT 'active'
                    CHECK (status IN ('planning','active','on_hold','done','archived')),
  color             text,
  start_date        date,
  target_date       date,
  deadline_date     date,
  default_view      text NOT NULL DEFAULT 'list' CHECK (default_view IN ('list','board','calendar','timeline')),
  board_columns     text NOT NULL DEFAULT 'sections' CHECK (board_columns IN ('sections','status')),
  progress_weighting text NOT NULL DEFAULT 'count' CHECK (progress_weighting IN ('count','estimate')),
  stall_after_days  integer NOT NULL DEFAULT 14 CHECK (stall_after_days > 0),
  rank              text COLLATE "C" NOT NULL DEFAULT 'm',
  last_activity_at  timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz,
  archived_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  version           integer NOT NULL DEFAULT 1
);
CREATE INDEX projects_area ON projects (area_id) WHERE deleted_at IS NULL;
CREATE TRIGGER projects_touch BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE project_sections (
  id          bigserial PRIMARY KEY,
  project_id  bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  collapsed   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_sections_project ON project_sections (project_id, rank);

CREATE TABLE people (
  id                  bigserial PRIMARY KEY,
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  nickname            text,
  is_self             boolean NOT NULL DEFAULT false,   -- the owner, so "me" is a person like anyone else
  relationship        text,                             -- "Mom", "Landlord", "Accountant"
  contact             jsonb NOT NULL DEFAULT '{}',      -- {"phones":[…],"emails":[…],"whatsapp":"+1…"}
  preferred_channel   text CHECK (preferred_channel IN ('sms','imessage','whatsapp','email','call','other')),
  birthday            date,                             -- year 1904 = year unknown (leap year, so 2/29 fits)
  notes               text NOT NULL DEFAULT '',
  keep_in_touch_days  integer CHECK (keep_in_touch_days > 0),
  last_contact_at     timestamptz,
  color               text,
  archived_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  version             integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX people_one_self ON people (is_self) WHERE is_self;
CREATE INDEX people_name_trgm ON people USING gin (name gin_trgm_ops);
CREATE TRIGGER people_touch BEFORE UPDATE ON people FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE tags (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  kind        text NOT NULL DEFAULT 'tag' CHECK (kind IN ('tag','context')),   -- context = @phone, @errands
  color       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tags_name ON tags (lower(name));

CREATE TABLE locations (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  address     text NOT NULL DEFAULT '',
  lat         double precision,
  lng         double precision,
  notes       text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE custom_fields (
  id           bigserial PRIMARY KEY,
  name         text NOT NULL,
  type         text NOT NULL CHECK (type IN ('text','number','money','date','select','url','checkbox')),
  options      jsonb NOT NULL DEFAULT '{}',     -- select choices, currency…
  rank         text COLLATE "C" NOT NULL DEFAULT 'm',
  archived_at  timestamptz
);

-- ── Routines: definitions, rule versions, groups, pauses ───────────────────

CREATE TABLE routine_groups (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,                    -- "Communication", "Household"
  color       text,
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE routines (
  id                    bigserial PRIMARY KEY,
  title                 text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  description           text NOT NULL DEFAULT '',
  group_id              bigint REFERENCES routine_groups(id) ON DELETE SET NULL,
  area_id               bigint REFERENCES areas(id) ON DELETE SET NULL,
  project_id            bigint REFERENCES projects(id) ON DELETE SET NULL,
  person_id             bigint REFERENCES people(id) ON DELETE CASCADE,   -- set for generated birthdays
  preset                text NOT NULL DEFAULT 'custom'
                        CHECK (preset IN ('communication','chore','bill','maintenance','habit','anniversary','custom')),
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','ended')),
  paused_at             timestamptz,
  resume_on             date,                   -- auto-resume (a job flips it back to active)
  priority              text NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent','high','normal','low')),
  estimate_min          integer CHECK (estimate_min >= 0),
  missed_policy         text NOT NULL DEFAULT 'expire'
                        CHECK (missed_policy IN ('expire','carry_one','carry_each','ask')),
  carry_cap             integer CHECK (carry_cap > 0),            -- carry_each: most open at once before asking
  notify_on_open        boolean NOT NULL DEFAULT false,
  template              jsonb NOT NULL DEFAULT '{}',
                        -- copied onto each occurrence as it materialises:
                        -- {"checklist":["Texts","WhatsApp","iMessage"],"tags":[3],"people":[{"id":4,"role":"involved"}],
                        --  "location_id":null,"description":"","custom":{"7":125.00}}
  materialized_through  timestamptz,            -- watermark: every slot with window_start ≤ this exists as a row
  last_completed_at     timestamptz,            -- drives after_completion rules
  rank                  text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz,
  version               integer NOT NULL DEFAULT 1
);
CREATE INDEX routines_active ON routines (status) WHERE deleted_at IS NULL;
CREATE TRIGGER routines_touch BEFORE UPDATE ON routines FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- A routine's schedule, versioned. "This and future" edits close the current
-- base version and open a new one. A temporary exception is an `override`
-- version for a date range, and it wins over the base inside that range.
CREATE TABLE routine_rules (
  id               bigserial PRIMARY KEY,
  routine_id       bigint NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  layer            text NOT NULL DEFAULT 'base' CHECK (layer IN ('base','override')),
  effective_from   date NOT NULL,               -- first civil date this version governs
  effective_until  date,                        -- exclusive; null = open-ended
  mode             text NOT NULL DEFAULT 'schedule' CHECK (mode IN ('schedule','after_completion','quota')),
  -- schedule mode (an RFC 5545 RRULE subset, stored structurally)
  freq             text CHECK (freq IN ('daily','weekly','monthly','yearly')),
  "interval"       integer NOT NULL DEFAULT 1 CHECK ("interval" BETWEEN 1 AND 1000),
  by_weekday       text[],                      -- {'MO','WE'}; with ordinals for monthly/yearly {'2TU','-1FR'}
  by_month_day     integer[],                   -- {1,15,-1}  (-1 = last day)
  by_month         integer[],                   -- {1..12}
  by_set_pos       integer[],                   -- {-1} = last of the set (e.g. last weekday of the month)
  start_date       date NOT NULL,               -- anchor for intervals (week parity, month steps)
  end_date         date,                        -- inclusive
  count            integer CHECK (count > 0),   -- total occurrences, counted from start_date
  overflow         text NOT NULL DEFAULT 'clamp' CHECK (overflow IN ('clamp','skip')),   -- the 31st in short months, 2/29
  -- slots within a day: [] = untimed (one occurrence per matched date)
  times            jsonb NOT NULL DEFAULT '[]',
                   -- [{"at":"10:00","label":"Morning messages","window_before_min":0,"window_after_min":180}]
  untimed_window   text NOT NULL DEFAULT 'day' CHECK (untimed_window IN ('day','week','month','flex')),
  window_before_days integer CHECK (window_before_days BETWEEN 0 AND 366),   -- flex: "around the 15th, 10th–20th"
  window_after_days  integer CHECK (window_after_days  BETWEEN 0 AND 366),
  deadline_days    integer CHECK (deadline_days >= 0),   -- occurrence deadline = its date + N days (bills)
  -- after_completion mode
  after_interval   integer CHECK (after_interval > 0),
  after_unit       text CHECK (after_unit IN ('day','week','month','year')),
  -- quota mode ("3× a week")
  quota_target     integer CHECK (quota_target > 0),
  quota_period     text CHECK (quota_period IN ('day','week','month')),
  -- time zone: null = floating (owner.current_tz at materialisation); else a fixed IANA zone
  tz               text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_until IS NULL OR effective_until > effective_from),
  CHECK (mode <> 'schedule'         OR freq IS NOT NULL),
  CHECK (mode <> 'after_completion' OR (after_interval IS NOT NULL AND after_unit IS NOT NULL)),
  CHECK (mode <> 'quota'            OR (quota_target IS NOT NULL AND quota_period IS NOT NULL)),
  CHECK (untimed_window <> 'flex'   OR (window_before_days IS NOT NULL AND window_after_days IS NOT NULL)),
  CHECK (layer = 'base' OR effective_until IS NOT NULL),           -- overrides are always temporary
  UNIQUE (routine_id, layer, effective_from)
);

-- Pauses: a routine, a whole group, or (both null) every routine, e.g. vacation mode.
CREATE TABLE routine_pauses (
  id          bigserial PRIMARY KEY,
  routine_id  bigint REFERENCES routines(id) ON DELETE CASCADE,
  group_id    bigint REFERENCES routine_groups(id) ON DELETE CASCADE,
  starts_on   date NOT NULL,
  ends_on     date NOT NULL,                    -- inclusive
  reason      text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on),
  CHECK (routine_id IS NULL OR group_id IS NULL)
);
CREATE INDEX routine_pauses_range ON routine_pauses (starts_on, ends_on);

-- ── Tasks (including materialised routine occurrences) ─────────────────────

CREATE TABLE tasks (
  id                   bigserial PRIMARY KEY,
  kind                 text NOT NULL DEFAULT 'task' CHECK (kind IN ('task','milestone','occurrence')),
  title                text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  description          text NOT NULL DEFAULT '',
  status               text NOT NULL DEFAULT 'inbox'
                       CHECK (status IN ('inbox','open','in_progress','waiting','someday',
                                         'done','skipped','canceled','missed')),
  priority             text NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent','high','normal','low')),
  parent_id            bigint REFERENCES tasks(id) ON DELETE CASCADE,
  project_id           bigint REFERENCES projects(id) ON DELETE SET NULL,
  section_id           bigint REFERENCES project_sections(id) ON DELETE SET NULL,
  area_id              bigint REFERENCES areas(id) ON DELETE SET NULL,
  -- plan: when you intend to do it
  scheduled_date       date,
  scheduled_time       time,
  scheduled_tz         text,                    -- null = floating (owner's current zone)
  scheduled_at         timestamptz,             -- the resolved instant, when a time is set (kept in sync by the app)
  duration_min         integer CHECK (duration_min > 0),   -- a time block's length
  -- commitment: when it must be done
  deadline_date        date,
  deadline_time        time,
  deadline_tz          text,
  deadline_at          timestamptz,             -- resolved instant (23:59:59 local when untimed, as Specular's 11:59 PM)
  start_after          timestamptz,             -- deferred / snoozed until
  estimate_min         integer CHECK (estimate_min >= 0),
  actual_min           integer CHECK (actual_min >= 0),    -- cache of time_entries, or entered at completion
  energy               text CHECK (energy IN ('low','medium','high')),
  location_id          bigint REFERENCES locations(id) ON DELETE SET NULL,
  -- waiting
  waiting_since        timestamptz,
  waiting_for          text,                    -- a thing rather than a person: "the refund", "the parcel"
  expected_by          date,
  follow_up_every_days integer CHECK (follow_up_every_days > 0),
  next_follow_up_at    timestamptz,
  blocked_note         text,                    -- a manual block (dependency blocks are derived)
  -- routine occurrence identity
  routine_id           bigint REFERENCES routines(id) ON DELETE CASCADE,
  rule_id              bigint REFERENCES routine_rules(id) ON DELETE SET NULL,
  occurrence_key       text,                    -- '2026-12-01T22:00' · '2026-12-01' · 'n:17' · 'q:2026-11-30:2'
  window_start         timestamptz,
  window_end           timestamptz,
  carried_into_id      bigint REFERENCES tasks(id) ON DELETE SET NULL,   -- carry_one: merged into this newer one
  missed_count         integer NOT NULL DEFAULT 0 CHECK (missed_count >= 0),
  -- completion
  completed_at         timestamptz,             -- set for done / skipped / canceled / missed
  outcome              text,
  times_postponed      integer NOT NULL DEFAULT 0 CHECK (times_postponed >= 0),
  -- bookkeeping
  rank                 text COLLATE "C" NOT NULL DEFAULT 'm',
  source               text NOT NULL DEFAULT 'manual'
                       CHECK (source IN ('manual','quick_add','api','share','email','ai','routine',
                                         'template','import','automation','calendar')),
  source_ref           text,
  idempotency_key      uuid UNIQUE,             -- client-generated per create: offline retries never duplicate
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
  CHECK (window_end IS NULL OR window_start IS NULL OR window_end > window_start),
  CHECK ((status IN ('done','skipped','canceled','missed')) = (completed_at IS NOT NULL)),
  UNIQUE (routine_id, occurrence_key)           -- the idempotency guarantee for materialisation
);
CREATE INDEX tasks_live_by_date   ON tasks (scheduled_date) WHERE deleted_at IS NULL AND completed_at IS NULL;
CREATE INDEX tasks_live_deadline  ON tasks (deadline_at)    WHERE deleted_at IS NULL AND completed_at IS NULL AND deadline_at IS NOT NULL;
CREATE INDEX tasks_status         ON tasks (status)         WHERE deleted_at IS NULL AND completed_at IS NULL;
CREATE INDEX tasks_project        ON tasks (project_id, section_id, rank) WHERE deleted_at IS NULL;
CREATE INDEX tasks_area           ON tasks (area_id) WHERE deleted_at IS NULL;
CREATE INDEX tasks_parent         ON tasks (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX tasks_open_windows   ON tasks (window_end) WHERE kind = 'occurrence' AND completed_at IS NULL;
CREATE INDEX tasks_completed      ON tasks (completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX tasks_follow_up      ON tasks (next_follow_up_at) WHERE completed_at IS NULL AND next_follow_up_at IS NOT NULL;
CREATE INDEX tasks_search         ON tasks USING gin (search);
CREATE INDEX tasks_title_trgm     ON tasks USING gin (title gin_trgm_ops);
CREATE TRIGGER tasks_touch BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- A task can't become its own ancestor.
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
    RAISE EXCEPTION 'task % cannot be a subtask of its own subtask %', NEW.id, NEW.parent_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_parent_cycle BEFORE INSERT OR UPDATE OF parent_id ON tasks
  FOR EACH ROW EXECUTE FUNCTION prevent_parent_cycle();

CREATE TABLE task_people (
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  person_id   bigint NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('requester','responsible','involved','waiting_on')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, person_id, role)
);
CREATE INDEX task_people_person ON task_people (person_id, role);
-- No 'responsible' row means the owner is responsible (keeps the common case row-free).

CREATE TABLE task_tags (
  task_id  bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tag_id   bigint NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, tag_id)
);
CREATE INDEX task_tags_tag ON task_tags (tag_id);

CREATE TABLE task_field_values (
  task_id   bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  field_id  bigint NOT NULL REFERENCES custom_fields(id) ON DELETE CASCADE,
  value     jsonb NOT NULL,
  PRIMARY KEY (task_id, field_id)
);

CREATE TABLE checklist_items (
  id          bigserial PRIMARY KEY,
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  text        text NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
  done_at     timestamptz,
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX checklist_items_task ON checklist_items (task_id, rank);

CREATE TABLE task_dependencies (
  task_id        bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,   -- waits…
  depends_on_id  bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,   -- …for this one
  lag_min        integer NOT NULL DEFAULT 0 CHECK (lag_min >= 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, depends_on_id),
  CHECK (task_id <> depends_on_id)
);
CREATE INDEX task_dependencies_reverse ON task_dependencies (depends_on_id);

-- No dependency cycles, even from two concurrent writes (the advisory lock serialises them).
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
    RAISE EXCEPTION 'dependency % → % would create a cycle', NEW.task_id, NEW.depends_on_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_dependencies_cycle BEFORE INSERT OR UPDATE ON task_dependencies
  FOR EACH ROW EXECUTE FUNCTION prevent_dependency_cycle();

-- Running notes: on a task, project, area or person (a follow-up note on a task names its person too).
CREATE TABLE notes (
  id          bigserial PRIMARY KEY,
  task_id     bigint REFERENCES tasks(id) ON DELETE CASCADE,
  project_id  bigint REFERENCES projects(id) ON DELETE CASCADE,
  area_id     bigint REFERENCES areas(id) ON DELETE CASCADE,
  person_id   bigint REFERENCES people(id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'note' CHECK (kind IN ('note','follow_up','call','message','meeting')),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(task_id, project_id, area_id, person_id) >= 1)
);
CREATE INDEX notes_task ON notes (task_id, created_at) WHERE task_id IS NOT NULL;
CREATE INDEX notes_person ON notes (person_id, created_at) WHERE person_id IS NOT NULL;
CREATE INDEX notes_project ON notes (project_id, created_at) WHERE project_id IS NOT NULL;

-- Attachments: files stored in Postgres (deduplicated by hash) or, later, object storage; or plain links.
CREATE TABLE blobs (
  id          bigserial PRIMARY KEY,
  sha256      bytea NOT NULL UNIQUE,
  bytes       bytea NOT NULL,
  size_bytes  integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 26214400),   -- 25 MB cap in the database
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE attachments (
  id          bigserial PRIMARY KEY,
  task_id     bigint REFERENCES tasks(id) ON DELETE CASCADE,
  project_id  bigint REFERENCES projects(id) ON DELETE CASCADE,
  person_id   bigint REFERENCES people(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('file','link')),
  title       text NOT NULL DEFAULT '',
  url         text,                              -- links
  filename    text,
  mime        text,
  size_bytes  integer,
  blob_id     bigint REFERENCES blobs(id) ON DELETE RESTRICT,
  storage     text NOT NULL DEFAULT 'db' CHECK (storage IN ('db','object')),
  object_key  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  CHECK (num_nonnulls(task_id, project_id, person_id) = 1),
  CHECK (kind <> 'link' OR url IS NOT NULL),
  CHECK (kind <> 'file' OR blob_id IS NOT NULL OR object_key IS NOT NULL)
);
CREATE INDEX attachments_task ON attachments (task_id) WHERE task_id IS NOT NULL;

CREATE TABLE reminders (
  id          bigserial PRIMARY KEY,
  task_id     bigint REFERENCES tasks(id) ON DELETE CASCADE,
  routine_id  bigint REFERENCES routines(id) ON DELETE CASCADE,   -- applies to every occurrence
  anchor      text NOT NULL CHECK (anchor IN ('absolute','scheduled','deadline','window_start','window_end',
                                               'event_start','event_end')),
  offset_min  integer NOT NULL DEFAULT 0,      -- negative = before the anchor
  at          timestamptz,                     -- absolute only
  channels    text[] NOT NULL DEFAULT '{bell,push}'
              CHECK (channels <@ ARRAY['bell','push','email','discord']::text[]),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(task_id, routine_id) = 1),
  CHECK ((anchor = 'absolute') = (at IS NOT NULL))
);
CREATE INDEX reminders_task ON reminders (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX reminders_routine ON reminders (routine_id) WHERE routine_id IS NOT NULL;

CREATE TABLE time_entries (
  id          bigserial PRIMARY KEY,
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  started_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz,
  source      text NOT NULL DEFAULT 'timer' CHECK (source IN ('timer','manual')),
  note        text NOT NULL DEFAULT '',
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE UNIQUE INDEX time_entries_one_running ON time_entries ((true)) WHERE ended_at IS NULL;   -- one timer at a time (Specular)
CREATE INDEX time_entries_task ON time_entries (task_id);
CREATE INDEX time_entries_started ON time_entries (started_at);

-- ── Calendar ───────────────────────────────────────────────────────────────

CREATE TABLE calendar_accounts (
  id                    bigserial PRIMARY KEY,
  provider              text NOT NULL CHECK (provider IN ('google')),
  account_email         text NOT NULL,
  refresh_token_sealed  text,
  access_token_sealed   text,
  access_expires_at     timestamptz,
  scopes                text[] NOT NULL DEFAULT '{}',
  status                text NOT NULL DEFAULT 'connected'
                        CHECK (status IN ('connected','needs_reauth','error','disconnected')),
  last_error            text,
  last_error_at         timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, account_email)
);

CREATE TABLE calendars (
  id                  bigserial PRIMARY KEY,
  account_id          bigint REFERENCES calendar_accounts(id) ON DELETE CASCADE,   -- null for local / ICS
  source              text NOT NULL CHECK (source IN ('google','local','ics')),
  external_id         text,                       -- Google calendar id
  ics_url_sealed      text,                       -- ICS subscriptions (URLs often carry secrets)
  name                text NOT NULL,
  color               text,
  tz                  text,
  access_role         text,                       -- Google: owner / writer / reader / freeBusyReader
  shown               boolean NOT NULL DEFAULT true,
  counts_as_busy      boolean NOT NULL DEFAULT true,
  is_write_target     boolean NOT NULL DEFAULT false,   -- where time blocks are written
  sync_token          text,
  last_synced_at      timestamptz,
  last_full_sync_at   timestamptz,
  watch_channel_id    uuid,
  watch_resource_id   text,
  watch_expires_at    timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, external_id),
  CHECK (source <> 'google' OR (account_id IS NOT NULL AND external_id IS NOT NULL)),
  CHECK (source <> 'ics' OR ics_url_sealed IS NOT NULL)
);
CREATE UNIQUE INDEX calendars_one_write_target ON calendars ((true)) WHERE is_write_target;

CREATE TABLE events (
  id                  bigserial PRIMARY KEY,
  calendar_id         bigint NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  external_id         text,                       -- Google event id (an instance id for recurring instances)
  ical_uid            text,
  recurring_event_id  text,                       -- the series this instance belongs to
  original_start      timestamptz,                -- the instance's slot in its series
  etag                text,
  title               text NOT NULL DEFAULT '',
  description         text NOT NULL DEFAULT '',
  location            text NOT NULL DEFAULT '',
  all_day             boolean NOT NULL DEFAULT false,
  start_at            timestamptz,
  end_at              timestamptz,
  start_date          date,                       -- all-day: first day
  end_date            date,                       -- all-day: day after the last (Google's exclusive end)
  tz                  text,
  status              text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','tentative','cancelled')),
  transparency        text NOT NULL DEFAULT 'opaque' CHECK (transparency IN ('opaque','transparent')),
  attendees           jsonb NOT NULL DEFAULT '[]',
  html_link           text,
  source_task_id      bigint REFERENCES tasks(id) ON DELETE SET NULL,   -- a time block this app wrote
  remote_updated_at   timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  UNIQUE (calendar_id, external_id),
  CHECK ((all_day AND start_date IS NOT NULL AND end_date IS NOT NULL)
      OR (NOT all_day AND start_at IS NOT NULL AND end_at IS NOT NULL AND end_at >= start_at))
);
CREATE INDEX events_timed ON events (start_at) WHERE deleted_at IS NULL AND NOT all_day;
CREATE INDEX events_all_day ON events (start_date) WHERE deleted_at IS NULL AND all_day;
CREATE INDEX events_series ON events (calendar_id, recurring_event_id) WHERE recurring_event_id IS NOT NULL;
CREATE TRIGGER events_touch BEFORE UPDATE ON events FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Every time or status change sync sees, so relative tasks move exactly once per change.
CREATE TABLE event_changes (
  id            bigserial PRIMARY KEY,
  event_id      bigint NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  seen_at       timestamptz NOT NULL DEFAULT now(),
  old_start     timestamptz,
  new_start     timestamptz,
  old_end       timestamptz,
  new_end       timestamptz,
  old_status    text,
  new_status    text,
  processed_at  timestamptz
);
CREATE INDEX event_changes_pending ON event_changes (seen_at) WHERE processed_at IS NULL;

CREATE TABLE task_event_links (
  id           bigserial PRIMARY KEY,
  task_id      bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  event_id     bigint NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  relation     text NOT NULL CHECK (relation IN ('prep','followup','during','block','related')),
  anchor       text NOT NULL DEFAULT 'start' CHECK (anchor IN ('start','end')),
  offset_min   integer,                          -- e.g. -720 = 12 h before the start; null = no relative timing
  moves        text NOT NULL DEFAULT 'scheduled' CHECK (moves IN ('scheduled','deadline','both')),
  follow_rule  text NOT NULL DEFAULT 'ask' CHECK (follow_rule IN ('auto','ask','never')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, event_id, relation)
);
CREATE INDEX task_event_links_event ON task_event_links (event_id);

-- ── Notifications ──────────────────────────────────────────────────────────

CREATE TABLE push_subscriptions (
  id               bigserial PRIMARY KEY,
  endpoint         text NOT NULL UNIQUE,
  p256dh           text NOT NULL,
  auth             text NOT NULL,
  user_agent       text NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_success_at  timestamptz,
  failure_count    integer NOT NULL DEFAULT 0,
  disabled_at      timestamptz
);

-- The outbox and the bell's history in one table. A reminder's row is
-- (re)computed whenever its subject changes; the dispatcher claims due rows
-- with FOR UPDATE SKIP LOCKED.
CREATE TABLE notifications (
  id            bigserial PRIMARY KEY,
  dedupe_key    text NOT NULL UNIQUE,            -- 'rem:12:task:88:2026-12-01T22:00Z', 'follow:88:2026-12-03'
  category      text NOT NULL,                   -- reminders, routines, deadlines, waiting, calendar, system, suggestions
  priority      text NOT NULL DEFAULT 'reminder' CHECK (priority IN ('critical','important','info','reminder')),
  subject_type  text,
  subject_id    bigint,
  title         text NOT NULL,
  body          text NOT NULL DEFAULT '',
  link          text NOT NULL DEFAULT '/',
  fire_at       timestamptz NOT NULL,
  stale_after   timestamptz,                     -- not sent at all once this has passed
  state         text NOT NULL DEFAULT 'pending'
                CHECK (state IN ('pending','held','sent','canceled','failed','stale')),
  channels      text[] NOT NULL DEFAULT '{bell,push}',
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text,
  sent_at       timestamptz,
  read_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_due ON notifications (fire_at) WHERE state = 'pending';
CREATE INDEX notifications_subject ON notifications (subject_type, subject_id) WHERE state IN ('pending','held');
CREATE INDEX notifications_bell ON notifications (sent_at DESC) WHERE state = 'sent';
CREATE TRIGGER notifications_touch BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ── Views, templates, suggestions, automations, reviews ────────────────────

CREATE TABLE saved_views (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  icon        text,
  query       jsonb NOT NULL,                    -- the filter AST (docs/04 §4.6), never SQL
  sort        jsonb NOT NULL DEFAULT '[]',
  group_by    text,
  layout      text NOT NULL DEFAULT 'list' CHECK (layout IN ('list','board','calendar','timeline')),
  pinned      boolean NOT NULL DEFAULT false,
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE templates (
  id            bigserial PRIMARY KEY,
  name          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('task','project','checklist','routine')),
  payload       jsonb NOT NULL,                  -- the shape to create, with {{variables}}
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);

-- Raw text handed in for extraction (paste, email-in, share, Shortcut). Purged after a retention period.
CREATE TABLE sources (
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('paste','email','share','api','discord')),
  sender        text NOT NULL DEFAULT '',
  subject       text NOT NULL DEFAULT '',
  body          text NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  error         text
);

CREATE TABLE suggestions (
  id          bigserial PRIMARY KEY,
  origin      text NOT NULL CHECK (origin IN ('ai','calendar','rule','duplicate','reschedule','automation','birthday','follow_up')),
  source_id   bigint REFERENCES sources(id) ON DELETE SET NULL,
  kind        text NOT NULL CHECK (kind IN ('create_task','update_task','create_routine','create_person',
                                            'link_event','reschedule','merge_duplicate','follow_up')),
  payload     jsonb NOT NULL,                    -- the proposed change, editable before accepting
  quote       text NOT NULL DEFAULT '',          -- the words it came from
  reason      text NOT NULL DEFAULT '',
  confidence  real CHECK (confidence BETWEEN 0 AND 1),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','dismissed','expired')),
  dedupe_key  text UNIQUE,                       -- the same suggestion is never proposed twice
  result      jsonb,                             -- what accepting created or changed
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz
);
CREATE INDEX suggestions_pending ON suggestions (created_at) WHERE status = 'pending';

CREATE TABLE automations (
  id           bigserial PRIMARY KEY,
  name         text NOT NULL,
  enabled      boolean NOT NULL DEFAULT true,
  trigger      jsonb NOT NULL,                   -- {"on":"task_completed","task_id":88} · {"on":"waiting_overdue"}
  condition    jsonb NOT NULL DEFAULT '{}',      -- {"outcome":"declined"}
  action       jsonb NOT NULL,                   -- {"create_from_template":5} · {"suggest":true}
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE automation_runs (
  id             bigserial PRIMARY KEY,
  automation_id  bigint NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  subject_key    text NOT NULL,                  -- what fired it ('task:88:done'): an automation runs once per subject
  ran_at         timestamptz NOT NULL DEFAULT now(),
  result         jsonb NOT NULL DEFAULT '{}',
  UNIQUE (automation_id, subject_key)
);

CREATE TABLE reviews (
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('daily','weekly')),
  period_start  date NOT NULL,
  started_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  progress      jsonb NOT NULL DEFAULT '{}',     -- step → state, so a review can be resumed
  notes         text NOT NULL DEFAULT '',
  UNIQUE (kind, period_start)
);

-- ── History, undo, idempotency, jobs, backups ──────────────────────────────

-- Append-only. Undo replays `before` for every row of a batch, inside one transaction.
CREATE TABLE activity_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  actor      text NOT NULL CHECK (actor IN ('me','job','sync','ai','api','automation','system')),
  batch_id   uuid NOT NULL,                      -- one user action (a bulk edit) = one batch = one Undo
  entity     text NOT NULL,                      -- 'task','routine','project','person','event','link','setting',…
  entity_id  bigint,
  action     text NOT NULL,                      -- created, updated, completed, reopened, rescheduled, deleted, restored…
  before     jsonb,                              -- changed fields only
  after      jsonb,
  undone_at  timestamptz
);
CREATE INDEX activity_entity ON activity_log (entity, entity_id, at);
CREATE INDEX activity_batch ON activity_log (batch_id);
CREATE INDEX activity_at ON activity_log (at);

-- Replayed mutations from the offline outbox (and any retried POST) answer from here.
CREATE TABLE request_keys (
  key         uuid PRIMARY KEY,
  route       text NOT NULL,
  status      integer NOT NULL,
  response    jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE job_runs (
  id           bigserial PRIMARY KEY,
  job          text NOT NULL,                    -- 'materialize', 'dispatch', 'calendar-sync', 'backup', 'purge-trash'
  run_key      text NOT NULL,                    -- '2026-12-01T09:41' for per-minute jobs, '2026-12-01' for daily
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','failed','skipped')),
  detail       jsonb NOT NULL DEFAULT '{}',
  error        text,
  UNIQUE (job, run_key)
);
CREATE INDEX job_runs_recent ON job_runs (job, started_at DESC);

CREATE TABLE backups (
  id            bigserial PRIMARY KEY,
  created_at    timestamptz NOT NULL DEFAULT now(),
  reason        text NOT NULL CHECK (reason IN ('scheduled','startup','manual','before_restore','before_import','before_migration')),
  sha256        bytea NOT NULL,                  -- unchanged data is never stored twice (Ash Health)
  size_bytes    integer NOT NULL,
  data          bytea NOT NULL,                  -- gzip of the JSON export (docs/07 §7.6)
  table_counts  jsonb NOT NULL DEFAULT '{}',
  schema_version text NOT NULL,
  pinned        boolean NOT NULL DEFAULT false,
  note          text NOT NULL DEFAULT ''
);
CREATE INDEX backups_created ON backups (created_at DESC);
