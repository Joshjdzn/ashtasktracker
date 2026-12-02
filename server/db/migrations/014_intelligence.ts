// Phase 7: intelligence and assistance.
//
// suggestion_states: what you decided about a suggestion. Suggestions
// themselves are never stored: the rules (shared/intel/detect.ts) make them
// from your records, on the device and the server alike. Only your decision
// is kept, by the suggestion's key, with the facts (fingerprint) it was about:
// dismissed or accepted stays set aside until the facts change; snoozed comes
// back on `until`. One row per suggestion, so two devices deciding at once
// can't make two. Backed up and restored with everything else.
//
// ai_requests: a ledger of requests to an AI provider (only when you've turned
// it on and asked): when, what for, how it went, how many tokens and bytes.
// Never the text sent or received. The daily and monthly limits count from it.
//
// notifications may also be 'suggestion': the one urgent-suggestions notice a day.
export default /* sql */ `
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_category_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_category_check
  CHECK (category IN ('reminder','routine','follow_up','agenda','review','suggestion','system','escalation','snooze'));

CREATE TABLE IF NOT EXISTS suggestion_states (
  id           bigserial PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key          text NOT NULL CHECK (length(key) BETWEEN 1 AND 600),
  kind         text NOT NULL,
  fingerprint  text NOT NULL CHECK (length(fingerprint) BETWEEN 1 AND 500),
  state        text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'dismissed', 'snoozed', 'accepted')),
  until        date,
  feedback     text CHECK (feedback IN ('useful', 'not_useful', 'wrong', 'handled')),
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, key),
  CHECK (state <> 'snoozed' OR until IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS suggestion_states_sync ON suggestion_states (user_id, updated_at);
DROP TRIGGER IF EXISTS suggestion_states_touch ON suggestion_states;
CREATE TRIGGER suggestion_states_touch BEFORE UPDATE ON suggestion_states FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE IF NOT EXISTS ai_requests (
  id             bigserial PRIMARY KEY,
  user_id        bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose        text NOT NULL CHECK (purpose IN ('capture', 'assistant')),
  provider       text NOT NULL,
  model          text NOT NULL,
  status         text NOT NULL CHECK (status IN ('ok', 'failed', 'timeout', 'malformed', 'limited')),
  input_tokens   integer,
  output_tokens  integer,
  bytes_sent     integer NOT NULL DEFAULT 0,
  duration_ms    integer,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_requests_user_time ON ai_requests (user_id, created_at);
`;
