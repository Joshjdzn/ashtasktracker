// Trusted devices: a session from "Keep me signed in on this device" lasts a
// year from its last use; any other session, 12 hours.
export default /* sql */ `
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS trusted boolean NOT NULL DEFAULT false;
UPDATE sessions SET trusted = true WHERE expires_at > now() + interval '1 day';
`;
