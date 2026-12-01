// How long a trusted device stays signed in after its last use: 90 days by
// default, or a year if you choose. Existing trusted sessions move to the new
// default (90 days from their last use) straight away.
export default /* sql */ `
ALTER TABLE users ADD COLUMN IF NOT EXISTS trusted_days smallint NOT NULL DEFAULT 90 CHECK (trusted_days IN (90, 365));
UPDATE sessions SET expires_at = least(expires_at, last_seen_at + interval '90 days') WHERE trusted AND revoked_at IS NULL;
`;
