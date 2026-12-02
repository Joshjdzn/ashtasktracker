-- ════════════════════════════════════════════════════════════════════════════
-- Ash Tasks: target schema (Postgres 16)
--
-- The complete intended data model for every phase, kept as one file so it
-- can be read and validated as a whole (ARCHITECTURE.md § Data explains it).
-- The app's migrations (server/db/migrations/) are the source of truth for
-- what exists today; each phase moves its part of this file into migrations.
--
-- Single user today, with room to grow: every root entity carries user_id,
-- and every query is scoped by it (server code never reads a root table
-- without the caller's user). Child rows inherit their owner via the parent.
--
-- Conventions
--   · Instants are timestamptz (UTC). Civil dates are `date`, and wall-clock
--     times are `time`, interpreted in a named IANA zone column or the
--     user's current zone.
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

CREATE TABLE users (
  id                  bigserial PRIMARY KEY,
  email               text NOT NULL,
  display_name        text NOT NULL DEFAULT '',
  role                text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner')),   -- room for more roles later
  password_hash       text NOT NULL,            -- scrypt "salt:hash"
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  totp_secret_sealed  text,                     -- sealed (key derived from SESSION_SECRET); null until enrolled
  totp_pending_sealed text,                     -- a secret being enrolled, until its first code is confirmed
  totp_enabled_at     timestamptz,
  totp_last_step      bigint,                   -- the last accepted 30-second step: a code can't be replayed
  recovery_codes      jsonb NOT NULL DEFAULT '[]',   -- SHA-256 of each unused code (high-entropy, single-use)
  home_tz             text NOT NULL DEFAULT 'America/New_York',
  current_tz          text NOT NULL DEFAULT 'America/New_York',   -- floating routines follow this
  week_start          smallint NOT NULL DEFAULT 1 CHECK (week_start BETWEEN 0 AND 6), -- 0 = Sunday
  day_rollover        time NOT NULL DEFAULT '04:00',               -- the logical day starts here
  working_hours       jsonb NOT NULL DEFAULT '{"1":["09:00","18:00"],"2":["09:00","18:00"],"3":["09:00","18:00"],"4":["09:00","18:00"],"5":["09:00","18:00"]}',
  daily_capacity_min  integer NOT NULL DEFAULT 360 CHECK (daily_capacity_min BETWEEN 0 AND 1440),
  sync_epoch          uuid NOT NULL DEFAULT gen_random_uuid(),   -- changed by a restore: devices reload everything
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  disabled_at         timestamptz
);
CREATE UNIQUE INDEX users_email ON users (lower(email));
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    bytea NOT NULL UNIQUE,          -- sha256 of the cookie value; the value itself is never stored
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  mfa_at        timestamptz,                    -- when the second factor was passed
  user_agent    text NOT NULL DEFAULT '',
  ip            inet,
  trusted       boolean NOT NULL DEFAULT false, -- "keep me signed in": your trusted days from last use, else 12 hours
  revoked_at    timestamptz,
  device_hash   text                             -- the browser's device cookie, hashed; known once a sign-in completes (Phase 8)
);
CREATE INDEX sessions_user ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE login_attempts (
  id  bigserial PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  ip       text NOT NULL DEFAULT '',
  account  text NOT NULL DEFAULT '',            -- the email tried, lower-cased
  ok       boolean NOT NULL,                     -- written false before the check, set true if it passes (Phase 8)
  kind     text NOT NULL DEFAULT 'password' CHECK (kind IN ('password','code','passkey')),   -- counted apart (Phase 8)
  device   text                                  -- a known device's hash: its own allowance (Phase 8)
);
CREATE INDEX login_attempts_recent ON login_attempts (at);

CREATE TABLE api_tokens (
  id            bigserial PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,                  -- "iPhone Shortcut"
  prefix        text NOT NULL,                  -- first characters, shown in Settings
  token_hash    bytea NOT NULL UNIQUE,
  scopes        text[] NOT NULL DEFAULT '{capture}' CHECK (scopes <@ ARRAY['capture','read','write','backup']::text[]),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  expires_at    timestamptz,
  revoked_at    timestamptz
);

CREATE TABLE app_settings (                     -- deployment-wide: VAPID keys, Google client, feature switches
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  secret      boolean NOT NULL DEFAULT false,   -- value is a sealed string; never sent to the client
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_settings (                    -- per person: navigation, defaults, notification prefs, sealed keys
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         text NOT NULL,
  value       jsonb NOT NULL,
  secret      boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- ── Organisation: areas, projects, people, tags, places, fields ────────────

CREATE TABLE areas (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id                 bigserial PRIMARY KEY,
  client_key         uuid,                      -- the key the device that made it chose (offline creation)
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
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id                bigserial PRIMARY KEY,
  client_key        uuid,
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
  progress_weighting text NOT NULL DEFAULT 'count' CHECK (progress_weighting IN ('count','estimate')),
  health            jsonb,                      -- Phase 5: this project's own health thresholds, or rules off (null: your defaults)
  fields            jsonb NOT NULL DEFAULT '[]', -- Phase 5: the custom fields its views show
  template_id       bigint,                     -- Phase 5: the template that made it (FK below, after templates)
  template_version  integer,                    --   and which version (never updated when the template changes)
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
  client_key  uuid,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  collapsed   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE INDEX project_sections_project ON project_sections (project_id, rank);
CREATE INDEX project_sections_sync ON project_sections (updated_at);   -- Phase 8: the incremental sync

CREATE TABLE people (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id                  bigserial PRIMARY KEY,
  client_key          uuid,
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  nickname            text,
  is_self             boolean NOT NULL DEFAULT false,   -- the user, so "me" is a person like anyone else
  relationship        text,                             -- "Mom", "Landlord", "Accountant"
  contacts            jsonb NOT NULL DEFAULT '[]',      -- Phase 5: [{"kind":"phone","value":"+1 555 0100","label":"Mobile"}] (phone, email, link, handle)
  preferred_channel   text CHECK (preferred_channel IN ('text','imessage','whatsapp','email','call','discord','other')),
  category            text CHECK (category IN ('family','friend','work','contractor','service','other')),   -- optional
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
CREATE UNIQUE INDEX people_one_self ON people (user_id) WHERE is_self;
CREATE INDEX people_name_trgm ON people USING gin (name gin_trgm_ops);
CREATE TRIGGER people_touch BEFORE UPDATE ON people FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE tags (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id          bigserial PRIMARY KEY,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  kind        text NOT NULL DEFAULT 'tag' CHECK (kind IN ('tag','context')),   -- context = @phone, @errands
  color       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tags_name ON tags (user_id, lower(name));

CREATE TABLE locations (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  address     text NOT NULL DEFAULT '',
  lat         double precision,
  lng         double precision,
  notes       text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Built in Phase 5 (server/db/migrations/010_project_tools.ts). A value lives with its task (task_field_values),
-- checked against its field's type by shared/fields.ts on both sides.
CREATE TABLE custom_fields (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id          bigserial PRIMARY KEY,
  client_key  uuid,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  type        text NOT NULL CHECK (type IN ('text','number','currency','date','checkbox','select','multi_select','url')),
  options     jsonb NOT NULL DEFAULT '{}',      -- choices (select, multi_select), currency code, decimals
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  UNIQUE (user_id, client_key)
);
CREATE UNIQUE INDEX custom_fields_name ON custom_fields (user_id, lower(name)) WHERE deleted_at IS NULL;

-- ── Routines: definitions, rule versions, groups, pauses ───────────────────
-- Built in Phase 2 (server/db/migrations/006_routines.ts); columns for later
-- phases are marked. docs/recurrence.md is the engine's contract.

CREATE TABLE routine_groups (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id          bigserial PRIMARY KEY,
  client_key  uuid,                             -- the key the device that made it chose
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),   -- "Messages", "Household"
  color       text,
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  UNIQUE (user_id, client_key)
);
CREATE TRIGGER routine_groups_touch BEFORE UPDATE ON routine_groups FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE routines (
  user_id               bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id                    bigserial PRIMARY KEY,
  client_key            uuid,
  title                 text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  description           text NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  group_id              bigint REFERENCES routine_groups(id) ON DELETE SET NULL,
  area_id               bigint REFERENCES areas(id) ON DELETE SET NULL,
  project_id            bigint REFERENCES projects(id) ON DELETE SET NULL,
  person_id             bigint REFERENCES people(id) ON DELETE SET NULL,  -- Phase 4: an important date of theirs (a birthday)
  prep_for              bigint REFERENCES routines(id) ON DELETE CASCADE, -- a prep routine ("buy a gift") for that date's routine
  origin_date           date,                                             -- the original date (year 1904 when unknown), for "turns 61"
  preset                text NOT NULL DEFAULT 'custom'
                        CHECK (preset IN ('communication','chore','bill','maintenance','habit','work','admin','anniversary','custom')),
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended')),   -- pausing is routine_pauses
  priority              text NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent','high','normal','low')),
  necessity             text NOT NULL DEFAULT 'must' CHECK (necessity IN ('must','optional')),   -- habits default optional
  channel               text CHECK (channel IN ('text','imessage','whatsapp','email','call','discord','other')),
  creates               text NOT NULL DEFAULT 'task' CHECK (creates IN ('task','project')),   -- Phase 5: recurring projects
  template_id           bigint,                 -- Phase 5 (FK added after templates): a recurring project template
  estimate_min          integer CHECK (estimate_min >= 0),
  missed_policy         text NOT NULL DEFAULT 'expire'
                        CHECK (missed_policy IN ('expire','carry_one','carry_each','shift','ask')),   -- 'ask': Phase 5
  carry_cap             integer CHECK (carry_cap > 0 AND carry_cap <= 50),   -- Phase 5: how many unfinished ones carry_each keeps
  notify                jsonb,                                    -- Phase 3: default / its own reminders / none, and escalation (shared/notify.ts)
  template              jsonb NOT NULL DEFAULT '{}',
                        -- copied onto each occurrence as it materialises:
                        -- {"checklist":["…"],"tags":["…"],"people":[{"personId":4,"role":"involved"}],"description":""}
  materialized_through  timestamptz,            -- watermark: every slot with window_start ≤ this exists as a row
  last_completed_at     timestamptz,
  rank                  text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at            timestamptz NOT NULL DEFAULT now(),   -- when you made it (an offline device's time): the first run counts from it
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz,
  version               integer NOT NULL DEFAULT 1,
  UNIQUE (user_id, client_key)
);
CREATE INDEX routines_active ON routines (user_id) WHERE deleted_at IS NULL AND status = 'active';
CREATE INDEX routines_sync ON routines (user_id, updated_at);
CREATE TRIGGER routines_touch BEFORE UPDATE ON routines FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- A routine's schedule, versioned. "This and future" edits close the current
-- base version and open a new one. A temporary exception is an `override`
-- version for a date range, and it wins over the base inside that range. The
-- rule itself (shared/recurrence/rule.ts RuleSpec: mode, freq, interval,
-- by_* lists, start/end/count, times with labels and windows, untimed and flex
-- windows, deadline days, after-completion and goal fields, measure, target,
-- stretch, unit, tz, grace) is validated by the app and stored whole.
CREATE TABLE routine_rules (
  id               bigserial PRIMARY KEY,
  routine_id       bigint NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  client_key       uuid,
  layer            text NOT NULL DEFAULT 'base' CHECK (layer IN ('base','override')),
  effective_from   date NOT NULL,               -- first civil date this version governs
  effective_until  date,                        -- exclusive; null = open-ended
  spec             jsonb NOT NULL CHECK (spec ? 'mode' AND spec ? 'startDate'),
                   -- {"mode":"schedule","freq":"daily","interval":1,"startDate":"2026-12-01",
                   --  "times":[{"at":"10:00","label":"Morning","after":180},{"at":"22:00","label":"Evening"}],
                   --  "measure":"check","tz":null,"graceMin":0,…}
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  CHECK (effective_until IS NULL OR effective_until > effective_from),
  CHECK (layer = 'base' OR effective_until IS NOT NULL),           -- exceptions are always temporary
  UNIQUE (routine_id, client_key)
);
CREATE INDEX routine_rules_routine ON routine_rules (routine_id, effective_from) WHERE deleted_at IS NULL;

-- Pauses: a routine, a whole group, or (both null) every routine: Away Mode,
-- which can keep some going (bills). ends_on 9999-12-31 = until you resume.
CREATE TABLE routine_pauses (
  user_id          bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id               bigserial PRIMARY KEY,
  client_key       uuid,
  routine_id       bigint REFERENCES routines(id) ON DELETE CASCADE,
  group_id         bigint REFERENCES routine_groups(id) ON DELETE CASCADE,
  starts_on        date NOT NULL,
  ends_on          date NOT NULL,               -- inclusive
  reason           text NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  except_routines  bigint[] NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  CHECK (ends_on >= starts_on),
  CHECK (routine_id IS NULL OR group_id IS NULL),
  UNIQUE (user_id, client_key)
);
CREATE INDEX routine_pauses_user ON routine_pauses (user_id, starts_on, ends_on) WHERE deleted_at IS NULL;

-- ── Tasks (including materialised routine occurrences) ─────────────────────

CREATE TABLE tasks (
  id                   bigserial PRIMARY KEY,
  user_id              bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind                 text NOT NULL DEFAULT 'task' CHECK (kind IN ('task','milestone','occurrence')),
  title                text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  description          text NOT NULL DEFAULT '',
  status               text NOT NULL DEFAULT 'inbox'
                       CHECK (status IN ('inbox','open','in_progress','waiting','someday',
                                         'done','skipped','canceled','missed')),
  priority             text NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent','high','normal','low')),
  necessity            text CHECK (necessity IN ('must','optional')),   -- null = derived (see docs/product.md § Today)
  channel              text CHECK (channel IN ('text','imessage','whatsapp','email','call','discord','other')),  -- a response owed
  parent_id            bigint REFERENCES tasks(id) ON DELETE CASCADE,
  project_id           bigint REFERENCES projects(id) ON DELETE SET NULL,
  section_id           bigint REFERENCES project_sections(id) ON DELETE SET NULL,
  area_id              bigint REFERENCES areas(id) ON DELETE SET NULL,
  -- plan: when you intend to do it
  scheduled_date       date,
  scheduled_time       time,
  scheduled_tz         text,                    -- null = floating (the user's current zone)
  scheduled_at         timestamptz,             -- the resolved instant, when a time is set (kept in sync by the app)
  duration_min         integer CHECK (duration_min > 0),   -- a time block's length
  -- commitment: when it must be done
  deadline_date        date,
  deadline_time        time,
  deadline_tz          text,
  deadline_at          timestamptz,             -- resolved instant (23:59:59 local when untimed, as Specular's 11:59 PM)
  -- availability: hidden from active views until then (defer / snooze)
  available_date       date,
  available_time       time,
  available_tz         text,
  available_at         timestamptz,             -- resolved instant (the logical-day start when untimed)
  -- a span of work (Phase 5): only you set it; the Timeline draws a bar from it and nothing else
  start_date           date,
  end_date             date,
  estimate_min         integer CHECK (estimate_min >= 0),
  actual_min           integer CHECK (actual_min >= 0),    -- cache of time_entries, or entered at completion
  energy               text CHECK (energy IN ('low','medium','high')),
  notify               jsonb,                   -- Phase 3: default / its own reminders / none, and escalation (shared/notify.ts)
  location_id          bigint REFERENCES locations(id) ON DELETE SET NULL,
  -- waiting
  waiting_since        timestamptz,
  waiting_for          text,                    -- a thing rather than a person: "the refund", "the parcel"
  expected_by          date,
  follow_up_every_days integer CHECK (follow_up_every_days > 0),
  follow_up_date       date,                    -- when to follow up (civil); next_follow_up_at is its instant (09:00 your time)
  first_due_date       date,                    -- a commitment's first due date, kept when it moves ("renegotiated")
  next_follow_up_at    timestamptz,
  blocked_note         text,                    -- a manual block (dependency blocks are derived)
  -- routine occurrence identity
  routine_id           bigint REFERENCES routines(id) ON DELETE CASCADE,
  rule_id              bigint REFERENCES routine_rules(id) ON DELETE SET NULL,
  occurrence_key       text,                    -- '2026-12-01T22:00' · '2026-12-01' · 'n:17' · 'q:2026-11-30:2'
  window_start         timestamptz,
  window_end           timestamptz,
  carried_into_id      bigint REFERENCES tasks(id) ON DELETE SET NULL,   -- carry_one: merged into this newer one
  slot_label           text CHECK (length(slot_label) <= 60),            -- "Morning", "Evening"
  detached             boolean NOT NULL DEFAULT false,                   -- edited on its own: schedule changes leave it alone
  missed_count         integer NOT NULL DEFAULT 0 CHECK (missed_count >= 0),
  -- measured completion (routine goals, "read 30 min", "8 glasses"): done when progress ≥ target
  measure              text NOT NULL DEFAULT 'check' CHECK (measure IN ('check','count','duration','quantity')),
  target_amount        numeric CHECK (target_amount > 0),
  stretch_amount       numeric,
  progress_amount      numeric NOT NULL DEFAULT 0 CHECK (progress_amount >= 0),
  unit                 text,
  spawned_project_id   bigint REFERENCES projects(id) ON DELETE SET NULL,  -- a recurring project's occurrence
  decided_at           timestamptz,             -- Phase 5: when you answered an *ask* routine's question about it
  -- completion
  completed_at         timestamptz,             -- set for done / skipped / canceled / missed
  outcome              text,
  times_postponed      integer NOT NULL DEFAULT 0 CHECK (times_postponed >= 0),
  -- bookkeeping
  rank                 text COLLATE "C" NOT NULL DEFAULT 'm',
  source               text NOT NULL DEFAULT 'manual'
                       CHECK (source IN ('manual','quick_add','bulk','api','share','email','ai','routine',
                                         'template','import','automation','calendar')),
  source_ref           text,
  idempotency_key      uuid,                    -- client-generated per create: offline retries never duplicate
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
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date),
  CHECK ((status IN ('done','skipped','canceled','missed')) = (completed_at IS NOT NULL)),
  UNIQUE (routine_id, occurrence_key),          -- the idempotency guarantee for materialisation
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX tasks_live_by_date   ON tasks (user_id, scheduled_date) WHERE deleted_at IS NULL AND completed_at IS NULL;
CREATE INDEX tasks_live_deadline  ON tasks (user_id, deadline_at) WHERE deleted_at IS NULL AND completed_at IS NULL AND deadline_at IS NOT NULL;
CREATE INDEX tasks_status         ON tasks (user_id, status) WHERE deleted_at IS NULL AND completed_at IS NULL;
CREATE INDEX tasks_responses      ON tasks (user_id, channel) WHERE channel IS NOT NULL AND completed_at IS NULL AND deleted_at IS NULL;
CREATE INDEX tasks_project        ON tasks (project_id, section_id, rank) WHERE deleted_at IS NULL;
CREATE INDEX tasks_area           ON tasks (area_id) WHERE deleted_at IS NULL;
CREATE INDEX tasks_parent         ON tasks (parent_id) WHERE parent_id IS NOT NULL;
-- Phase 8: an index under each foreign key from tasks, so deleting what it names doesn't read every task (docs/performance.md)
CREATE INDEX tasks_carried_into   ON tasks (carried_into_id) WHERE carried_into_id IS NOT NULL;
CREATE INDEX tasks_section        ON tasks (section_id) WHERE section_id IS NOT NULL;
CREATE INDEX tasks_rule           ON tasks (rule_id) WHERE rule_id IS NOT NULL;
CREATE INDEX tasks_area           ON tasks (area_id) WHERE area_id IS NOT NULL;
CREATE INDEX tasks_top_rank       ON tasks (user_id, rank) WHERE parent_id IS NULL;   -- a new task goes after the last one
CREATE INDEX tasks_project_all    ON tasks (project_id) WHERE project_id IS NOT NULL;   -- deleted tasks too (history, removing a project)
CREATE INDEX tasks_open_windows   ON tasks (window_end) WHERE kind = 'occurrence' AND completed_at IS NULL;
CREATE INDEX tasks_completed      ON tasks (user_id, completed_at) WHERE completed_at IS NOT NULL;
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
  role        text NOT NULL CHECK (role IN ('requester','promised_to','responsible','involved','waiting_on','for')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, person_id, role)
);
CREATE INDEX task_people_person ON task_people (person_id, role);
-- No 'responsible' row means the user is responsible (keeps the common case row-free).
-- requester = they asked me; promised_to = I offered. Both make it a commitment to that person.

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
  client_key  uuid,
  text        text NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
  done_at     timestamptz,
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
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

-- The notes log (as built, migration 009): a dated note on a person, a task or a
-- project; a follow-up on Sam's task names both. Links are SET NULL so purging a
-- task keeps the note on the person; a note with nothing left is purged.
CREATE TABLE notes (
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
CREATE INDEX notes_user ON notes (user_id, updated_at);
CREATE INDEX notes_person ON notes (person_id, noted_at) WHERE person_id IS NOT NULL;
CREATE INDEX notes_task ON notes (task_id, noted_at) WHERE task_id IS NOT NULL;
CREATE INDEX notes_project ON notes (project_id, noted_at) WHERE project_id IS NOT NULL;
CREATE INDEX notes_body_trgm ON notes USING gin (body gin_trgm_ops);
CREATE TRIGGER notes_touch BEFORE UPDATE ON notes FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Attachments (built in Phase 5): content stored once per account by its SHA-256 (blobs), outside the snapshots,
-- kept while any snapshot could need it and copied off-site encrypted (ARCHITECTURE.md §13); the rows that name it.
-- Links are plain URLs in a task's notes; object storage is for later, past ~1 GB (D9).
CREATE TABLE blobs (
  id                 bigserial PRIMARY KEY,
  user_id            bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha256             text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes              bytea NOT NULL,
  size_bytes         integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 26214400),   -- 25 MB a file
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_backed_up_at  timestamptz,                -- the newest snapshot whose rows name it
  offsite_at         timestamptz,                -- uploaded to the bucket
  UNIQUE (user_id, sha256)
);

CREATE TABLE attachments (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key  uuid,
  task_id     bigint REFERENCES tasks(id) ON DELETE CASCADE,
  project_id  bigint REFERENCES projects(id) ON DELETE CASCADE,
  filename    text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  mime        text NOT NULL CHECK (length(mime) BETWEEN 1 AND 255),
  size_bytes  integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 26214400),
  sha256      text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),   -- its content in blobs (same user)
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  CHECK (num_nonnulls(task_id, project_id) = 1),
  UNIQUE (user_id, client_key)
);
CREATE INDEX attachments_task ON attachments (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX attachments_sync ON attachments (user_id, updated_at);   -- Phase 8: the incremental sync

CREATE TABLE reminders (
  id          bigserial PRIMARY KEY,
  task_id     bigint REFERENCES tasks(id) ON DELETE CASCADE,
  routine_id  bigint REFERENCES routines(id) ON DELETE CASCADE,   -- applies to every occurrence
  anchor      text NOT NULL CHECK (anchor IN ('absolute','scheduled','deadline','window_start','window_end',
                                               'event_start','event_end')),
  offset_min  integer NOT NULL DEFAULT 0,      -- negative = before the anchor
  at          timestamptz,                     -- absolute only
  channels    text[] NOT NULL DEFAULT '{bell,push}'
              CHECK (channels <@ ARRAY['bell','push','discord','email']::text[]),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(task_id, routine_id) = 1),
  CHECK ((anchor = 'absolute') = (at IS NOT NULL))
);
CREATE INDEX reminders_task ON reminders (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX reminders_routine ON reminders (routine_id) WHERE routine_id IS NOT NULL;

CREATE TABLE time_entries (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  started_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz,
  source      text NOT NULL DEFAULT 'timer' CHECK (source IN ('timer','manual','block')),
  block_id    bigint,                          -- a done time block's entry (its foreign key is set with the calendar's tables, below)
  note        text NOT NULL DEFAULT '',
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE UNIQUE INDEX time_entries_one_running ON time_entries (user_id) WHERE ended_at IS NULL;   -- one timer at a time (Specular)
CREATE UNIQUE INDEX time_entries_one_per_block ON time_entries (block_id) WHERE block_id IS NOT NULL;
CREATE INDEX time_entries_task ON time_entries (task_id);
CREATE INDEX time_entries_started ON time_entries (started_at);

-- Progress toward a measured occurrence: +1 (count), minutes (duration, also fed by timers), or a quantity.
CREATE TABLE progress_entries (
  id          bigserial PRIMARY KEY,
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  amount      numeric NOT NULL CHECK (amount <> 0),        -- negative corrects a mistake
  at          timestamptz NOT NULL DEFAULT now(),
  source      text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','timer','check','import')),
  note        text NOT NULL DEFAULT '',
  deleted_at  timestamptz                        -- undone (Undo removes the entry and its effect together)
);
CREATE INDEX progress_entries_task ON progress_entries (task_id, at);

-- ── Calendar ───────────────────────────────────────────────────────────────
-- As built in Phase 6 (migrations 012 and 013; ARCHITECTURE.md §11).
-- Phase 6: calendars, events, appointment-linked tasks and time blocks
-- (ARCHITECTURE.md §11, docs/plan.md Phase 6).
--
-- - calendar_accounts: a connected Google account. Its tokens are sealed
--   (server/crypto/seal.ts) and never in a backup, so this table isn't either;
--   reconnecting after a restore finds its calendars again by the account's
--   email (calendars hold the email, not a reference).
-- - oauth_states: a sign-in to Google in progress (its state and PKCE
--   verifier), used once and kept ten minutes at most.
-- - calendars: Google calendars you can choose to sync (selected), whether
--   each is shown and counts as busy, the one Ash Tasks writes time blocks to
--   (is_write_target), sync and push-channel bookkeeping; and local calendars
--   (your appointments made here).
-- - events: the mirror of the events in the calendars you sync (each instance
--   of a recurring event its own row, with its series and original start),
--   and appointments made here. An all-day event's end_date is the day after
--   its last, as Google has it.
-- - event_series: how far ahead each recurring series has been expanded.
-- - task_event_links: a task tied to an appointment, timed relative to it
--   (elapsed minutes, or local days and a time), which of its dates follow it,
--   what happens when it moves or is cancelled, and the appointment's times as
--   the task's dates were last set from (applied_*): a difference is a change
--   to apply or ask about, exactly once.
-- - time_blocks: time reserved for a task (several per task, never a copy of
--   it), and its state in the Ash Tasks calendar. A block marked done can add
--   its length to the task's recorded time: that entry names the block
--   (time_entries.block_id, source 'block'), so it's made once and goes if
--   the block is no longer done.

CREATE TABLE calendar_accounts (
  user_id               bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id                    bigserial PRIMARY KEY,
  provider              text NOT NULL DEFAULT 'google' CHECK (provider IN ('google')),
  account_email         text NOT NULL,
  refresh_token_sealed  text,
  access_token_sealed   text,
  access_expires_at     timestamptz,
  scopes                text[] NOT NULL DEFAULT '{}',
  status                text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','needs_reauth','error','disconnected')),
  last_error            text,
  last_error_at         timestamptz,
  failures              integer NOT NULL DEFAULT 0,
  next_attempt_at       timestamptz,
  listed_at             timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider, account_email)
);
CREATE TRIGGER calendar_accounts_touch BEFORE UPDATE ON calendar_accounts FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE oauth_states (
  state_hash       text PRIMARY KEY,
  user_id          bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verifier_sealed  text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  used_at          timestamptz
);

CREATE TABLE calendars (
  id                 bigserial PRIMARY KEY,
  user_id            bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key         uuid,
  source             text NOT NULL CHECK (source IN ('google','local','ics')),
  account_email      text,
  external_id        text,
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  color              text,
  tz                 text,
  access_role        text,
  selected           boolean NOT NULL DEFAULT false,
  shown              boolean NOT NULL DEFAULT true,
  counts_as_busy     boolean NOT NULL DEFAULT true,
  is_write_target    boolean NOT NULL DEFAULT false,
  sync_token         text,
  synced_at          timestamptz,
  full_synced_at     timestamptz,
  sync_error         text,
  dirty_at           timestamptz,
  watch_channel_id   uuid,
  watch_token_hash   text,
  watch_resource_id  text,
  watch_expires_at   timestamptz,
  ics_url_sealed     text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz,
  UNIQUE (user_id, client_key),
  CHECK (source <> 'google' OR (account_email IS NOT NULL AND external_id IS NOT NULL))
);
CREATE UNIQUE INDEX calendars_google ON calendars (user_id, account_email, external_id) WHERE source = 'google';
CREATE UNIQUE INDEX calendars_one_write_target ON calendars (user_id) WHERE is_write_target AND deleted_at IS NULL;
CREATE INDEX calendars_sync ON calendars (user_id, updated_at);
CREATE INDEX calendars_watch ON calendars (watch_channel_id) WHERE watch_channel_id IS NOT NULL;
CREATE TRIGGER calendars_touch BEFORE UPDATE ON calendars FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE events (
  id                  bigserial PRIMARY KEY,
  user_id             bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  calendar_id         bigint NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  client_key          uuid,
  external_id         text,
  ical_uid            text,
  recurring_event_id  text,
  original_start      text,
  etag                text,
  title               text NOT NULL DEFAULT '' CHECK (length(title) <= 1000),
  description         text NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  location            text NOT NULL DEFAULT '' CHECK (length(location) <= 1000),
  all_day             boolean NOT NULL DEFAULT false,
  start_at            timestamptz,
  end_at              timestamptz,
  start_date          date,
  end_date            date,
  tz                  text,
  status              text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','tentative','cancelled')),
  transparency        text NOT NULL DEFAULT 'opaque' CHECK (transparency IN ('opaque','transparent')),
  is_appointment      boolean NOT NULL DEFAULT false,
  block_key           uuid,
  html_link           text,
  remote_updated_at   timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  UNIQUE (calendar_id, external_id),
  UNIQUE (user_id, client_key),
  CHECK ((all_day AND start_date IS NOT NULL AND end_date IS NOT NULL AND end_date > start_date)
      OR (NOT all_day AND start_at IS NOT NULL AND end_at IS NOT NULL AND end_at >= start_at))
);
CREATE INDEX events_timed ON events (user_id, start_at) WHERE deleted_at IS NULL AND NOT all_day;
CREATE INDEX events_all_day ON events (user_id, start_date) WHERE deleted_at IS NULL AND all_day;
CREATE INDEX events_series ON events (calendar_id, recurring_event_id) WHERE recurring_event_id IS NOT NULL;
CREATE INDEX events_uid ON events (user_id, ical_uid) WHERE ical_uid IS NOT NULL;
CREATE INDEX events_sync ON events (user_id, updated_at);
CREATE TRIGGER events_touch BEFORE UPDATE ON events FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE event_series (
  calendar_id     bigint NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  series_id       text NOT NULL,
  expanded_until  timestamptz NOT NULL,
  PRIMARY KEY (calendar_id, series_id)
);

CREATE TABLE task_event_links (
  id             bigserial PRIMARY KEY,
  client_key     uuid,
  task_id        bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  event_id       bigint NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  relation       text NOT NULL DEFAULT 'prep' CHECK (relation IN ('prep','followup','during','related')),
  anchor         text NOT NULL DEFAULT 'start' CHECK (anchor IN ('start','end')),
  offset_kind    text NOT NULL DEFAULT 'none' CHECK (offset_kind IN ('none','elapsed','local')),
  offset_min     integer CHECK (offset_min BETWEEN -525600 AND 525600),
  offset_days    integer CHECK (offset_days BETWEEN -366 AND 366),
  offset_time    time,
  moves          text[] NOT NULL DEFAULT '{scheduled}' CHECK (moves <@ ARRAY['scheduled','deadline','available']::text[]),
  on_move        text NOT NULL DEFAULT 'ask' CHECK (on_move IN ('auto','ask','never')),
  on_cancel      text NOT NULL DEFAULT 'ask' CHECK (on_cancel IN ('ask','cancel','keep','unlink')),
  applied_start  timestamptz,
  applied_end    timestamptz,
  applied_status text,
  pinned_at      timestamptz,
  decided_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,
  CHECK (offset_kind <> 'elapsed' OR offset_min IS NOT NULL),
  CHECK (offset_kind <> 'local' OR offset_days IS NOT NULL)
);
CREATE UNIQUE INDEX task_event_links_one ON task_event_links (task_id, event_id, relation) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX task_event_links_key ON task_event_links (task_id, client_key) WHERE client_key IS NOT NULL;
CREATE INDEX task_event_links_event ON task_event_links (event_id);
CREATE INDEX task_event_links_sync ON task_event_links (updated_at);
CREATE TRIGGER task_event_links_touch BEFORE UPDATE ON task_event_links FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE time_blocks (
  id               bigserial PRIMARY KEY,
  user_id          bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key       uuid,
  task_id          bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  start_at         timestamptz NOT NULL,
  end_at           timestamptz NOT NULL,
  done_at          timestamptz,
  remote_state     text NOT NULL DEFAULT 'none' CHECK (remote_state IN ('none','pending','synced','failed','conflict')),
  remote_id        text,
  remote_etag      text,
  remote_start     timestamptz,
  remote_end       timestamptz,
  remote_error     text,
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  UNIQUE (user_id, client_key),
  CHECK (end_at > start_at)
);
CREATE INDEX time_blocks_task ON time_blocks (task_id);
CREATE INDEX time_blocks_when ON time_blocks (user_id, start_at) WHERE deleted_at IS NULL;
CREATE INDEX time_blocks_push ON time_blocks (next_attempt_at) WHERE remote_state = 'pending';
CREATE INDEX time_blocks_sync ON time_blocks (user_id, updated_at);
CREATE TRIGGER time_blocks_touch BEFORE UPDATE ON time_blocks FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- a done block's time, recorded once on its task (removing the block keeps it; "not done" takes it back)
ALTER TABLE time_entries ADD CONSTRAINT time_entries_block_fk FOREIGN KEY (block_id) REFERENCES time_blocks(id) ON DELETE CASCADE;

-- Phase 6: your private calendar feed (an ICS address other calendar apps
-- subscribe to). Only a hash of its secret is kept: the address is shown when
-- it's made, and making a new one turns the old one off. Not in backups (a
-- restore never brings back an address you turned off).
--
-- Subscriptions to other calendars' ICS addresses use calendars (source 'ics',
-- the address sealed in ics_url_sealed, migration 012) and events.
CREATE TABLE calendar_feeds (
  user_id       bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);

-- ── Notifications ──────────────────────────────────────────────────────────
-- As built in Phase 3 (migration 008; ARCHITECTURE.md §12). A notification is
-- one thing to tell you, planned idempotently by its dedupe key; each channel
-- and device it goes to is a delivery with its own state, attempts and error.
-- Delivery is at least once: push replaces a repeat by tag and Topic.

CREATE TABLE notifications (
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id            bigserial PRIMARY KEY,
  dedupe_key    text NOT NULL,                   -- 'task:88:scheduled:0:2026-12-01T20:00:00.000Z', 'grp:3:2026-12-01T15:00:00.000Z'
  category      text NOT NULL CHECK (category IN ('reminder','routine','follow_up','agenda','review','suggestion','system','escalation','snooze')),
  planned       boolean NOT NULL DEFAULT true,   -- made by the planner (which may cancel it if it's no longer wanted)
  priority      text NOT NULL DEFAULT 'normal' CHECK (priority IN ('high','normal','low')),
  title         text NOT NULL CHECK (length(title) <= 300),
  body          text NOT NULL DEFAULT '' CHECK (length(body) <= 2000),
  link          text NOT NULL DEFAULT '/',
  subject_ids   bigint[] NOT NULL DEFAULT '{}',  -- the tasks or occurrences it's about
  channels      text[] NOT NULL CHECK (channels <@ ARRAY['bell','push','discord']::text[]),
  fire_at       timestamptz NOT NULL,
  stale_after   timestamptz,                     -- not sent at all once this has passed (kept in the history)
  state         text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','canceled','stale','failed')),
  note          text,                            -- why it was held, cancelled or not sent
  parent_id     bigint REFERENCES notifications(id) ON DELETE SET NULL,   -- a snooze or an escalation of this one
  read_at       timestamptz,
  acted_at      timestamptz,                     -- done or snoozed from the notification itself
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX notifications_due ON notifications (fire_at) WHERE state = 'pending';
CREATE INDEX notifications_recent ON notifications (user_id, fire_at DESC);
CREATE TRIGGER notifications_touch BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE push_subscriptions (
  user_id          bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id               bigserial PRIMARY KEY,
  endpoint         text NOT NULL CHECK (length(endpoint) <= 1000),
  p256dh           text NOT NULL,
  auth             text NOT NULL,
  user_agent       text NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_success_at  timestamptz,
  last_failure_at  timestamptz,
  last_error       text,
  disabled_at      timestamptz,                  -- expired (404/410), revoked, or removed: never sent to again
  disabled_reason  text,
  session_id       uuid REFERENCES sessions(id) ON DELETE SET NULL,   -- signing out or revoking it turns push off (Phase 8)
  UNIQUE (user_id, endpoint)
);

-- Phase 8: passkeys (R14). Credentials: never in a backup or an export.
CREATE TABLE passkeys (
  id             bigserial PRIMARY KEY,
  user_id        bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id  text NOT NULL UNIQUE CHECK (length(credential_id) BETWEEN 16 AND 1400),
  public_key     bytea NOT NULL,
  counter        bigint NOT NULL DEFAULT 0 CHECK (counter >= 0),
  transports     jsonb NOT NULL DEFAULT '[]',
  device_type    text NOT NULL DEFAULT 'singleDevice' CHECK (device_type IN ('singleDevice', 'multiDevice')),
  backed_up      boolean NOT NULL DEFAULT false,
  aaguid         text,
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz
);
-- a challenge a passkey must sign: once, for minutes, for its purpose (and, except signing in, its account and session)
CREATE TABLE webauthn_challenges (
  challenge   text PRIMARY KEY CHECK (length(challenge) BETWEEN 32 AND 200),
  purpose     text NOT NULL CHECK (purpose IN ('register', 'login', 'confirm')),
  user_id     bigint REFERENCES users(id) ON DELETE CASCADE,
  session_id  uuid REFERENCES sessions(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  ip          text NOT NULL DEFAULT '',          -- who asked: one address may only ask for a few sign-in challenges a minute
  CHECK (purpose = 'login' OR (user_id IS NOT NULL AND session_id IS NOT NULL))
);

CREATE TABLE deliveries (
  id               bigserial PRIMARY KEY,
  notification_id  bigint NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  channel          text NOT NULL CHECK (channel IN ('bell','push','discord')),
  target           text NOT NULL DEFAULT '',     -- a push subscription's id; '' for the bell and Discord
  state            text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','failed','gone','held','skipped')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  claimed_at       timestamptz,
  sent_at          timestamptz,
  bundled_into     bigint REFERENCES deliveries(id) ON DELETE SET NULL,   -- sent together with others, in that one's message
  held             boolean NOT NULL DEFAULT false,                        -- waited for quiet hours to end (then sent, however late)
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notification_id, channel, target)
);
CREATE INDEX deliveries_due ON deliveries (next_attempt_at) WHERE state IN ('pending','held');

-- ── Views, templates, suggestions, AI usage, reviews ───────────────────────

CREATE TABLE saved_views (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id          bigserial PRIMARY KEY,
  client_key  uuid,
  name        text NOT NULL,
  icon        text,
  query       text NOT NULL DEFAULT '' CHECK (length(query) <= 1000),   -- the filter language as typed (shared/tasks/filter.ts), never SQL
  sort        text NOT NULL DEFAULT 'smart',
  group_by    text NOT NULL DEFAULT 'none',
  layout      text NOT NULL DEFAULT 'list' CHECK (layout IN ('list','board','calendar','timeline')),   -- 'calendar' is later
  project_id  bigint REFERENCES projects(id) ON DELETE CASCADE,   -- Phase 5: a view that belongs to one project
  options     jsonb NOT NULL DEFAULT '{}',      -- Phase 5: the Board's card fields, the Timeline's zoom
  pinned      boolean NOT NULL DEFAULT false,
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Built in Phase 5 for projects (server/db/migrations/010_project_tools.ts); other kinds and link defaults later.
CREATE TABLE templates (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id            bigserial PRIMARY KEY,
  client_key    uuid,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description   text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  kind          text NOT NULL DEFAULT 'project' CHECK (kind IN ('project')),   -- later: 'task','checklist','routine'
  payload       jsonb NOT NULL,                  -- sections, steps, relative dates, people, fields; {{month}}, {{year}}… in names
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_used_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  UNIQUE (user_id, client_key)
);

-- every version a template has had (append-only), so a project names the exact one that made it
CREATE TABLE template_versions (
  template_id  bigint NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  version      integer NOT NULL CHECK (version >= 1),
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, version)
);
ALTER TABLE projects ADD CONSTRAINT projects_template_fk FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE SET NULL;

ALTER TABLE routines ADD CONSTRAINT routines_template_fk FOREIGN KEY (template_id) REFERENCES templates(id) ON DELETE SET NULL;
ALTER TABLE routines ADD CONSTRAINT routines_project_needs_template CHECK (creates = 'task' OR template_id IS NOT NULL);

-- As built in Phase 7 (migration 014; ARCHITECTURE.md §15, D65–D74). Suggestions
-- are never stored: the rules (shared/intel/detect.ts) make them from your
-- records. Only your decision about one is kept, by its key, with the facts
-- (fingerprint) it was about: dismissed or accepted stays set aside until the
-- facts change; snoozed comes back on `until`. Pasted text is never stored
-- (what you keep becomes ordinary records), and there's no automations engine:
-- a follow-up or a waiting trigger is a suggestion you accept.
CREATE TABLE suggestion_states (
  id           bigserial PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key          text NOT NULL CHECK (length(key) BETWEEN 1 AND 600),    -- 'duplicate|task:12|task:40', 'deadline_capacity|date:2026-12-11'
  kind         text NOT NULL,
  fingerprint  text NOT NULL CHECK (length(fingerprint) BETWEEN 1 AND 500), -- 'due=2026-11-30'
  state        text NOT NULL DEFAULT 'open' CHECK (state IN ('open','dismissed','snoozed','accepted')),
  until        date,
  feedback     text CHECK (feedback IN ('useful','not_useful','wrong','handled')),
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, key),
  CHECK (state <> 'snoozed' OR until IS NOT NULL)
);
CREATE INDEX suggestion_states_sync ON suggestion_states (user_id, updated_at);
CREATE TRIGGER suggestion_states_touch BEFORE UPDATE ON suggestion_states FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Requests to an AI provider (only when you've turned it on and pressed an AI
-- button): counts and sizes, never the text sent or received. The daily and
-- monthly limits count from here. Not backed up.
CREATE TABLE ai_requests (
  id             bigserial PRIMARY KEY,
  user_id        bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose        text NOT NULL CHECK (purpose IN ('capture','assistant')),
  provider       text NOT NULL,
  model          text NOT NULL,
  status         text NOT NULL CHECK (status IN ('ok','failed','timeout','malformed','limited')),
  input_tokens   integer,
  output_tokens  integer,
  bytes_sent     integer NOT NULL DEFAULT 0,
  duration_ms    integer,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_requests_user_time ON ai_requests (user_id, created_at);

-- Built in Phase 5 for the weekly review (its content is derived; only where you are is stored).
CREATE TABLE reviews (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('weekly')),   -- later perhaps 'daily'
  period_start  date NOT NULL,                   -- the week's first day
  step          text NOT NULL DEFAULT '' CHECK (length(step) <= 40),
  progress      jsonb NOT NULL DEFAULT '{}',     -- {"seen":[…],"priorities":[…],"captured":n}, so a review can be resumed
  started_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind, period_start)
);
CREATE INDEX reviews_sync ON reviews (user_id, updated_at);   -- Phase 8: the incremental sync


-- ── History, undo, idempotency, jobs, backups ──────────────────────────────

-- Append-only. Undo replays `before` for every row of a batch, inside one transaction.
CREATE TABLE activity_log (
  id         bigserial PRIMARY KEY,
  user_id    bigint REFERENCES users(id) ON DELETE CASCADE,   -- null for system events
  at         timestamptz NOT NULL DEFAULT now(),
  actor      text NOT NULL CHECK (actor IN ('me','job','sync','ai','api','automation','system')),
  batch_id   uuid NOT NULL,                      -- one user action (a bulk edit) = one batch = one Undo
  entity     text NOT NULL,                      -- 'task','routine','project','person','event','link','setting',…
  entity_id  bigint,
  action     text NOT NULL,                      -- created, updated, completed, reopened, rescheduled, deleted, restored…
  before     jsonb,                              -- changed fields only
  after      jsonb,
  version_after integer,                         -- the entity's version once this change applied
  undone_at  timestamptz,
  undo_of    uuid                                -- set on the entries an undo wrote (they're undoable too)
);
CREATE INDEX activity_entity ON activity_log (entity, entity_id, at);
CREATE INDEX activity_batch ON activity_log (batch_id);
CREATE INDEX activity_at ON activity_log (at);

-- Replayed mutations from the offline outbox (and any retried POST) answer from here.
CREATE TABLE request_keys (
  key         uuid PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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
  sha256        bytea NOT NULL,                  -- of the plaintext: unchanged data is never stored twice (Ash Health)
  size_bytes    integer NOT NULL,
  data          bytea NOT NULL,                  -- AES-256-GCM(gzip(JSON export)), key BACKUP_ENCRYPTION_KEY
  key_id        text NOT NULL,                   -- which backup key sealed it (first 8 hex of its SHA-256)
  offsite_key   text,                            -- object key once copied off-site
  offsite_at    timestamptz,
  offsite_error text,
  table_counts  jsonb NOT NULL DEFAULT '{}',
  schema_version text NOT NULL,
  pinned        boolean NOT NULL DEFAULT false,
  note          text NOT NULL DEFAULT '',
  blob_refs     text[]                           -- the attachment content its rows name (R33)
);
CREATE INDEX backups_created ON backups (created_at DESC);

-- Off-site retention (R33, migration 011): what's in progress, what each off-site snapshot names, each file's
-- state, and the audit of every cleanup run. Bookkeeping about the backups, so none is itself backed up.
CREATE TABLE backup_ops (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('snapshot','restore','offsite_upload')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);
CREATE TABLE offsite_snapshots (
  key         text PRIMARY KEY,
  created_at  timestamptz NOT NULL,
  blob_refs   text[] NOT NULL,
  refs_from   text NOT NULL CHECK (refs_from IN ('upload','read')),
  seen_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE TABLE offsite_files (
  key                 text PRIMARY KEY,
  first_seen_at       timestamptz NOT NULL DEFAULT now(),
  unreferenced_since  timestamptz,
  attempts            integer NOT NULL DEFAULT 0,
  last_error          text,
  deleted_at          timestamptz
);
CREATE TABLE offsite_cleanup_runs (
  id              bigserial PRIMARY KEY,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  mode            text NOT NULL CHECK (mode IN ('on','dry-run')),
  retention_days  integer NOT NULL,
  safety_days     integer NOT NULL,
  outcome         text NOT NULL CHECK (outcome IN ('done','kept_all','failed')),
  reason          text,
  counts          jsonb NOT NULL DEFAULT '{}',
  details         jsonb NOT NULL DEFAULT '[]'
);
