// Phase 5: project views, templates, recurring projects, custom fields, the
// weekly review and attachments (docs/plan.md Phase 5), with Phase 4's
// follow-ons (contact details, health thresholds).
//
// - people.contacts: phones, emails, handles and links, each with a label
//   ([{ "kind": "phone", "value": "+1 555 0100", "label": "Mobile" }]).
// - projects: start_date joins the model (it existed unused); health holds a
//   project's own thresholds (null: your defaults); fields lists the custom
//   fields its views show; template_id and template_version say which version
//   of which template made it (never updated when the template changes).
// - tasks: an optional start and end (a span of work, for the Timeline), and
//   decided_at: when you answered an *ask* routine's question about it.
// - custom_fields and task_field_values: your field definitions, and each
//   task's values (validated by the app against the field's type). A value
//   lives with its task, so sync, history and backups treat it as part of it.
// - templates and template_versions: a template's current payload, and every
//   version it has had (append-only), so a project can name the exact one.
// - routines: creates a task or a project (from template_id), carry_cap, and
//   the *ask* missed policy.
// - saved_views: a layout (list, board, timeline), an optional project it
//   belongs to, and its options (card fields, zoom); grouping and sorting by
//   section, person or a custom field.
// - reviews: the weekly review's progress (step, what you picked), so it can
//   be resumed on another device.
// - blobs and attachments: file content stored once per account by its
//   SHA-256, and the attachment rows that name it. Backups carry the rows;
//   content stays in blobs, kept while any backup could need it
//   (ARCHITECTURE.md §13).
export default /* sql */ `
ALTER TABLE people ADD COLUMN IF NOT EXISTS contacts jsonb NOT NULL DEFAULT '[]';

ALTER TABLE projects ADD COLUMN IF NOT EXISTS health jsonb;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS fields jsonb NOT NULL DEFAULT '[]';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS template_version integer;

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS start_date date;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS end_date date;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS decided_at timestamptz;
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_span_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_span_check CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date);

CREATE TABLE IF NOT EXISTS custom_fields (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key  uuid,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  type        text NOT NULL CHECK (type IN ('text','number','currency','date','checkbox','select','multi_select','url')),
  options     jsonb NOT NULL DEFAULT '{}',
  rank        text COLLATE "C" NOT NULL DEFAULT 'm',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  UNIQUE (user_id, client_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS custom_fields_name ON custom_fields (user_id, lower(name)) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS custom_fields_sync ON custom_fields (user_id, updated_at);
DROP TRIGGER IF EXISTS custom_fields_touch ON custom_fields;
CREATE TRIGGER custom_fields_touch BEFORE UPDATE ON custom_fields FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE IF NOT EXISTS task_field_values (
  task_id   bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  field_id  bigint NOT NULL REFERENCES custom_fields(id) ON DELETE CASCADE,
  value     jsonb NOT NULL,
  PRIMARY KEY (task_id, field_id)
);
CREATE INDEX IF NOT EXISTS task_field_values_field ON task_field_values (field_id);

CREATE TABLE IF NOT EXISTS templates (
  id            bigserial PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key    uuid,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description   text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  kind          text NOT NULL DEFAULT 'project' CHECK (kind IN ('project')),
  payload       jsonb NOT NULL,
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_used_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  UNIQUE (user_id, client_key)
);
CREATE INDEX IF NOT EXISTS templates_sync ON templates (user_id, updated_at);
DROP TRIGGER IF EXISTS templates_touch ON templates;
CREATE TRIGGER templates_touch BEFORE UPDATE ON templates FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE IF NOT EXISTS template_versions (
  template_id  bigint NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  version      integer NOT NULL CHECK (version >= 1),
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, version)
);

ALTER TABLE projects ADD COLUMN IF NOT EXISTS template_id bigint REFERENCES templates(id) ON DELETE SET NULL;

ALTER TABLE routines ADD COLUMN IF NOT EXISTS creates text NOT NULL DEFAULT 'task' CHECK (creates IN ('task','project'));
ALTER TABLE routines ADD COLUMN IF NOT EXISTS template_id bigint REFERENCES templates(id) ON DELETE SET NULL;
ALTER TABLE routines ADD COLUMN IF NOT EXISTS carry_cap integer CHECK (carry_cap > 0 AND carry_cap <= 50);
ALTER TABLE routines DROP CONSTRAINT IF EXISTS routines_missed_policy_check;
ALTER TABLE routines ADD CONSTRAINT routines_missed_policy_check CHECK (missed_policy IN ('expire','carry_one','carry_each','shift','ask'));
CREATE INDEX IF NOT EXISTS tasks_spawned ON tasks (spawned_project_id) WHERE spawned_project_id IS NOT NULL;

ALTER TABLE saved_views ADD COLUMN IF NOT EXISTS layout text NOT NULL DEFAULT 'list' CHECK (layout IN ('list','board','timeline'));
ALTER TABLE saved_views ADD COLUMN IF NOT EXISTS project_id bigint REFERENCES projects(id) ON DELETE CASCADE;
ALTER TABLE saved_views ADD COLUMN IF NOT EXISTS options jsonb NOT NULL DEFAULT '{}';
ALTER TABLE saved_views DROP CONSTRAINT IF EXISTS saved_views_group_by_check;
ALTER TABLE saved_views ADD CONSTRAINT saved_views_group_by_check
  CHECK (group_by IN ('none','area','project','day','priority','status','tag','section','person') OR group_by ~ '^field:[0-9]+$');
ALTER TABLE saved_views DROP CONSTRAINT IF EXISTS saved_views_sort_check;
ALTER TABLE saved_views ADD CONSTRAINT saved_views_sort_check
  CHECK (sort IN ('smart','due','scheduled','created','title','priority','manual') OR sort ~ '^field:[0-9]+$');

CREATE TABLE IF NOT EXISTS reviews (
  id            bigserial PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('weekly')),
  period_start  date NOT NULL,
  step          text NOT NULL DEFAULT '' CHECK (length(step) <= 40),
  progress      jsonb NOT NULL DEFAULT '{}',
  started_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind, period_start)
);
DROP TRIGGER IF EXISTS reviews_touch ON reviews;
CREATE TRIGGER reviews_touch BEFORE UPDATE ON reviews FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE IF NOT EXISTS blobs (
  id                 bigserial PRIMARY KEY,
  user_id            bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha256             text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes              bytea NOT NULL,
  size_bytes         integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 26214400),
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_backed_up_at  timestamptz,
  offsite_at         timestamptz,
  UNIQUE (user_id, sha256)
);

CREATE TABLE IF NOT EXISTS attachments (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_key  uuid,
  task_id     bigint REFERENCES tasks(id) ON DELETE CASCADE,
  project_id  bigint REFERENCES projects(id) ON DELETE CASCADE,
  filename    text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  mime        text NOT NULL CHECK (length(mime) BETWEEN 1 AND 255),
  size_bytes  integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 26214400),
  sha256      text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  CHECK (num_nonnulls(task_id, project_id) = 1),
  UNIQUE (user_id, client_key)
);
CREATE INDEX IF NOT EXISTS attachments_task ON attachments (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS attachments_project ON attachments (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS attachments_blob ON attachments (user_id, sha256);
DROP TRIGGER IF EXISTS attachments_touch ON attachments;
CREATE TRIGGER attachments_touch BEFORE UPDATE ON attachments FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
`;
