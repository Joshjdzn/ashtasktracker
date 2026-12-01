// Phase 6: calendars, events, appointment-linked tasks and time blocks
// (ARCHITECTURE.md §11, docs/plan.md Phase 6).
//
// - calendar_accounts: a connected Google account. Its tokens are sealed
//   (server/crypto/seal.ts) and never in a backup, so this table isn't either;
//   reconnecting after a restore finds its calendars again by the account's
//   email (calendars hold the email, not a reference).
// - oauth_states: a sign-in to Google in progress (its state and PKCE
//   verifier), used once and kept ten minutes at most.
// - calendars: Google calendars you can choose to sync (selected), whether
//   each is shown and counts as busy, the one Ash Tasks writes time blocks to
//   (is_write_target), sync and push-channel bookkeeping; and local calendars
//   (your appointments made here).
// - events: the mirror of the events in the calendars you sync (each instance
//   of a recurring event its own row, with its series and original start),
//   and appointments made here. An all-day event's end_date is the day after
//   its last, as Google has it.
// - event_series: how far ahead each recurring series has been expanded.
// - task_event_links: a task tied to an appointment, timed relative to it
//   (elapsed minutes, or local days and a time), which of its dates follow it,
//   what happens when it moves or is cancelled, and the appointment's times as
//   the task's dates were last set from (applied_*): a difference is a change
//   to apply or ask about, exactly once.
// - time_blocks: time reserved for a task (several per task, never a copy of
//   it), and its state in the Ash Tasks calendar. A block marked done can add
//   its length to the task's recorded time: that entry names the block
//   (time_entries.block_id, source 'block'), so it's made once and goes if
//   the block is no longer done.
export default /* sql */ `
CREATE TABLE IF NOT EXISTS calendar_accounts (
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
DROP TRIGGER IF EXISTS calendar_accounts_touch ON calendar_accounts;
CREATE TRIGGER calendar_accounts_touch BEFORE UPDATE ON calendar_accounts FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash       text PRIMARY KEY,
  user_id          bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verifier_sealed  text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  used_at          timestamptz
);

CREATE TABLE IF NOT EXISTS calendars (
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
CREATE UNIQUE INDEX IF NOT EXISTS calendars_google ON calendars (user_id, account_email, external_id) WHERE source = 'google';
CREATE UNIQUE INDEX IF NOT EXISTS calendars_one_write_target ON calendars (user_id) WHERE is_write_target AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS calendars_sync ON calendars (user_id, updated_at);
CREATE INDEX IF NOT EXISTS calendars_watch ON calendars (watch_channel_id) WHERE watch_channel_id IS NOT NULL;
DROP TRIGGER IF EXISTS calendars_touch ON calendars;
CREATE TRIGGER calendars_touch BEFORE UPDATE ON calendars FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE IF NOT EXISTS events (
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
CREATE INDEX IF NOT EXISTS events_timed ON events (user_id, start_at) WHERE deleted_at IS NULL AND NOT all_day;
CREATE INDEX IF NOT EXISTS events_all_day ON events (user_id, start_date) WHERE deleted_at IS NULL AND all_day;
CREATE INDEX IF NOT EXISTS events_series ON events (calendar_id, recurring_event_id) WHERE recurring_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_uid ON events (user_id, ical_uid) WHERE ical_uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_sync ON events (user_id, updated_at);
DROP TRIGGER IF EXISTS events_touch ON events;
CREATE TRIGGER events_touch BEFORE UPDATE ON events FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE IF NOT EXISTS event_series (
  calendar_id     bigint NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  series_id       text NOT NULL,
  expanded_until  timestamptz NOT NULL,
  PRIMARY KEY (calendar_id, series_id)
);

CREATE TABLE IF NOT EXISTS task_event_links (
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
CREATE UNIQUE INDEX IF NOT EXISTS task_event_links_one ON task_event_links (task_id, event_id, relation) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS task_event_links_key ON task_event_links (task_id, client_key) WHERE client_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS task_event_links_event ON task_event_links (event_id);
CREATE INDEX IF NOT EXISTS task_event_links_sync ON task_event_links (updated_at);
DROP TRIGGER IF EXISTS task_event_links_touch ON task_event_links;
CREATE TRIGGER task_event_links_touch BEFORE UPDATE ON task_event_links FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE IF NOT EXISTS time_blocks (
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
CREATE INDEX IF NOT EXISTS time_blocks_task ON time_blocks (task_id);
CREATE INDEX IF NOT EXISTS time_blocks_when ON time_blocks (user_id, start_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS time_blocks_push ON time_blocks (next_attempt_at) WHERE remote_state = 'pending';
CREATE INDEX IF NOT EXISTS time_blocks_sync ON time_blocks (user_id, updated_at);
DROP TRIGGER IF EXISTS time_blocks_touch ON time_blocks;
CREATE TRIGGER time_blocks_touch BEFORE UPDATE ON time_blocks FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

ALTER TABLE time_entries DROP CONSTRAINT IF EXISTS time_entries_source_check;
ALTER TABLE time_entries ADD CONSTRAINT time_entries_source_check CHECK (source IN ('timer','manual','block'));
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS block_id bigint REFERENCES time_blocks(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS time_entries_one_per_block ON time_entries (block_id) WHERE block_id IS NOT NULL;
`;
