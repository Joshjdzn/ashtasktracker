// Phase 3: notifications (docs/plan.md Phase 3, ARCHITECTURE.md §12).
//
// A notification is one thing to tell you ("Messages · Morning", "Call the
// bank at 3 PM", the morning agenda), with a dedupe key that makes planning it
// idempotent. Each channel it goes to (the bell, each push subscription,
// Discord) is a delivery with its own state, attempts and error, so retries are
// per channel and the history can say exactly what reached you.
//
// Per-task and per-routine choices (default / their own reminders / none, and
// escalation) live on the row as `notify` (jsonb), so they sync, undo and
// conflict like any other field.
export default /* sql */ `
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS notify jsonb;
ALTER TABLE routines ADD COLUMN IF NOT EXISTS notify jsonb;

CREATE TABLE IF NOT EXISTS notifications (
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id            bigserial PRIMARY KEY,
  dedupe_key    text NOT NULL,                   -- 'task:88:scheduled:0:2026-12-01T20:00:00.000Z', 'grp:3:2026-12-01T15:00:00.000Z'
  category      text NOT NULL CHECK (category IN ('reminder','routine','follow_up','agenda','review','system','escalation','snooze')),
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
CREATE INDEX IF NOT EXISTS notifications_due ON notifications (fire_at) WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS notifications_recent ON notifications (user_id, fire_at DESC);
CREATE TRIGGER notifications_touch BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE IF NOT EXISTS push_subscriptions (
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
  UNIQUE (user_id, endpoint)
);

CREATE TABLE IF NOT EXISTS deliveries (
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
CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries (next_attempt_at) WHERE state IN ('pending','held');
`;
