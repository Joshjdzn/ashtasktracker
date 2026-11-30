// Phase 0: the account, security, settings, history, jobs and backups.
// Matches docs/schema.sql (users, sessions, login_attempts, api_tokens,
// app_settings, user_settings, activity_log, request_keys, job_runs, backups).

export default /* sql */ `
CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

CREATE TABLE users (
  id                  bigserial PRIMARY KEY,
  email               text NOT NULL,
  display_name        text NOT NULL DEFAULT '',
  role                text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner')),
  password_hash       text NOT NULL,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  totp_secret_sealed  text,
  totp_pending_sealed text,
  totp_enabled_at     timestamptz,
  totp_last_step      bigint,
  recovery_codes      jsonb NOT NULL DEFAULT '[]',
  home_tz             text NOT NULL DEFAULT 'America/New_York',
  current_tz          text NOT NULL DEFAULT 'America/New_York',
  week_start          smallint NOT NULL DEFAULT 1 CHECK (week_start BETWEEN 0 AND 6),
  day_rollover        time NOT NULL DEFAULT '04:00',
  working_hours       jsonb NOT NULL DEFAULT '{"1":["09:00","18:00"],"2":["09:00","18:00"],"3":["09:00","18:00"],"4":["09:00","18:00"],"5":["09:00","18:00"]}',
  daily_capacity_min  integer NOT NULL DEFAULT 360 CHECK (daily_capacity_min BETWEEN 0 AND 1440),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  disabled_at         timestamptz
);
CREATE UNIQUE INDEX users_email ON users (lower(email));
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    bytea NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  mfa_at        timestamptz,
  user_agent    text NOT NULL DEFAULT '',
  ip            text NOT NULL DEFAULT '',
  revoked_at    timestamptz
);
CREATE INDEX sessions_user ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE login_attempts (
  id       bigserial PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  ip       text NOT NULL DEFAULT '',
  account  text NOT NULL DEFAULT '',
  ok       boolean NOT NULL
);
CREATE INDEX login_attempts_recent ON login_attempts (at);
CREATE INDEX login_attempts_ip ON login_attempts (ip, at) WHERE NOT ok;
CREATE INDEX login_attempts_account ON login_attempts (account, at) WHERE NOT ok;

CREATE TABLE api_tokens (
  id            bigserial PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  prefix        text NOT NULL,
  token_hash    bytea NOT NULL UNIQUE,
  scopes        text[] NOT NULL DEFAULT '{capture}' CHECK (scopes <@ ARRAY['capture','read','write','backup']::text[]),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  expires_at    timestamptz,
  revoked_at    timestamptz
);

CREATE TABLE app_settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  secret      boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_settings (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         text NOT NULL,
  value       jsonb NOT NULL,
  secret      boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

CREATE TABLE activity_log (
  id            bigserial PRIMARY KEY,
  user_id       bigint REFERENCES users(id) ON DELETE CASCADE,
  at            timestamptz NOT NULL DEFAULT now(),
  actor         text NOT NULL CHECK (actor IN ('me','job','sync','ai','api','automation','system')),
  batch_id      uuid NOT NULL,
  entity        text NOT NULL,
  entity_id     bigint,
  action        text NOT NULL,
  before        jsonb,
  after         jsonb,
  version_after integer,
  undone_at     timestamptz,
  undo_of       uuid
);
CREATE INDEX activity_entity ON activity_log (entity, entity_id, at);
CREATE INDEX activity_batch ON activity_log (batch_id);
CREATE INDEX activity_at ON activity_log (user_id, at);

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
  job          text NOT NULL,
  run_key      text NOT NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','failed','skipped')),
  detail       jsonb NOT NULL DEFAULT '{}',
  error        text,
  UNIQUE (job, run_key)
);
CREATE INDEX job_runs_recent ON job_runs (job, started_at DESC);

CREATE TABLE backups (
  id             bigserial PRIMARY KEY,
  created_at     timestamptz NOT NULL DEFAULT now(),
  reason         text NOT NULL CHECK (reason IN ('scheduled','startup','manual','before_restore','before_import','before_migration','uploaded')),
  sha256         bytea NOT NULL,
  size_bytes     integer NOT NULL,
  data           bytea NOT NULL,
  key_id         text NOT NULL,
  offsite_key    text,
  offsite_at     timestamptz,
  offsite_error  text,
  table_counts   jsonb NOT NULL DEFAULT '{}',
  schema_version text NOT NULL,
  pinned         boolean NOT NULL DEFAULT false,
  note           text NOT NULL DEFAULT ''
);
CREATE INDEX backups_created ON backups (created_at DESC);
`;
