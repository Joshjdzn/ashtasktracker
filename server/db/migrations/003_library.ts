// Phase 1: what tasks belong to and involve. Areas, projects and their
// sections, people (you included, as the self person), tags and saved views.
// Each table a client can create rows in offline has client_key: the id the
// device made up, so a replayed create finds the row instead of duplicating it.
// Matches docs/schema.sql.

export default /* sql */ `
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- A restore writes rows back exactly as they were, so timestamp triggers stand
-- aside while ash.restoring is on (SET LOCAL, inside the restore's transaction).
CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('ash.restoring', true) = 'on' THEN RETURN NEW; END IF;
  NEW.updated_at := now(); RETURN NEW;
END $$;

-- Devices sync by "what changed since my cursor". A restore changes the epoch,
-- which tells every device to reload everything instead.
ALTER TABLE users ADD COLUMN IF NOT EXISTS sync_epoch uuid NOT NULL DEFAULT gen_random_uuid();

CREATE TABLE areas (
  id                 bigserial PRIMARY KEY,
  user_id            bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key         uuid,
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  color              text NOT NULL DEFAULT '#9D89EF',
  description        text NOT NULL DEFAULT '',
  standard           text NOT NULL DEFAULT '',
  rank               text COLLATE "C" NOT NULL DEFAULT 'm',
  archived_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz,
  UNIQUE (user_id, client_key)
);
CREATE INDEX areas_user ON areas (user_id, updated_at);
CREATE TRIGGER areas_touch BEFORE UPDATE ON areas FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE projects (
  id                bigserial PRIMARY KEY,
  user_id           bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key        uuid,
  area_id           bigint REFERENCES areas(id) ON DELETE SET NULL,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  outcome           text NOT NULL DEFAULT '',
  description       text NOT NULL DEFAULT '',
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('planning','active','on_hold','done','archived')),
  color             text,
  start_date        date,
  target_date       date,
  deadline_date     date,
  rank              text COLLATE "C" NOT NULL DEFAULT 'm',
  completed_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  UNIQUE (user_id, client_key)
);
CREATE INDEX projects_user ON projects (user_id, updated_at);
CREATE INDEX projects_name_trgm ON projects USING gin (name gin_trgm_ops);
CREATE TRIGGER projects_touch BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE project_sections (
  id          bigserial PRIMARY KEY,
  project_id  bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  client_key  uuid,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  UNIQUE (project_id, client_key)
);
CREATE INDEX project_sections_project ON project_sections (project_id, rank);
CREATE TRIGGER project_sections_touch BEFORE UPDATE ON project_sections FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE people (
  id                  bigserial PRIMARY KEY,
  user_id             bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key          uuid,
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  is_self             boolean NOT NULL DEFAULT false,
  relationship        text NOT NULL DEFAULT '',
  preferred_channel   text CHECK (preferred_channel IN ('text','imessage','whatsapp','email','call','discord','other')),
  notes               text NOT NULL DEFAULT '',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  archived_at         timestamptz,
  deleted_at          timestamptz,
  UNIQUE (user_id, client_key)
);
CREATE UNIQUE INDEX people_one_self ON people (user_id) WHERE is_self;
CREATE INDEX people_user ON people (user_id, updated_at);
CREATE INDEX people_name_trgm ON people USING gin (name gin_trgm_ops);
CREATE TRIGGER people_touch BEFORE UPDATE ON people FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
INSERT INTO people (user_id, name, is_self)
  SELECT u.id, CASE WHEN u.display_name <> '' THEN u.display_name ELSE 'Me' END, true FROM users u
  WHERE NOT EXISTS (SELECT 1 FROM people p WHERE p.user_id = u.id AND p.is_self);

CREATE TABLE tags (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  color       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tags_name ON tags (user_id, lower(name));

-- A saved view is a query in the search language ("area:Home due:<7d -is:done"),
-- so it can be read and edited as text; shared/tasks/filter.ts parses it.
CREATE TABLE saved_views (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key  uuid,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  query       text NOT NULL DEFAULT '' CHECK (length(query) <= 1000),
  group_by    text NOT NULL DEFAULT 'none' CHECK (group_by IN ('none','area','project','day','priority','status','tag')),
  sort        text NOT NULL DEFAULT 'smart' CHECK (sort IN ('smart','due','scheduled','created','title','priority')),
  pinned      boolean NOT NULL DEFAULT true,
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  UNIQUE (user_id, client_key)
);
CREATE TRIGGER saved_views_touch BEFORE UPDATE ON saved_views FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
`;
