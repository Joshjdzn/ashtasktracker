// Phase 6: your private calendar feed (an ICS address other calendar apps
// subscribe to). Only a hash of its secret is kept: the address is shown when
// it's made, and making a new one turns the old one off. Not in backups (a
// restore never brings back an address you turned off).
//
// Subscriptions to other calendars' ICS addresses use calendars (source 'ics',
// the address sealed in ics_url_sealed, migration 012) and events.
export default /* sql */ `
CREATE TABLE IF NOT EXISTS calendar_feeds (
  user_id       bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);
`;
