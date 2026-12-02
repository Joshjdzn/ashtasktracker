// Phase 8 (the security re-check, NEW-3): the address that asked for each
// passkey challenge, so how many one address may ask for can be limited (a
// flood from one place can't use up everyone's sign-in challenges).
export default /* sql */ `
ALTER TABLE webauthn_challenges ADD COLUMN IF NOT EXISTS ip text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS webauthn_challenges_ip ON webauthn_challenges (ip, created_at);
`;
