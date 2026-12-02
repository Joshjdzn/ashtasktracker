// Phase 8: passkeys and the security review's fixes.
//
// passkeys: WebAuthn credentials you've added (R14): the public key and its
// signature counter, how it's stored (synced or on one device), your name for
// it, and when it was last used. Removing one deletes its row. Credentials,
// so never in a backup or an export.
//
// webauthn_challenges: each challenge a passkey must sign, used once and for a
// few minutes only, bound to its purpose (register, sign in, confirm it's you)
// and, except for signing in, to the account and session that asked.
//
// login_attempts: what was checked (a password, a code, a passkey), so wrong
// codes are counted apart from wrong passwords; and the device, when it's one
// you've signed in on before, so a stranger's failures can't lock it out.
//
// sessions.device_hash: the device cookie's hash, which makes a device known
// once a sign-in on it is complete.
//
// push_subscriptions.session_id: the session that turned push on, so signing
// out or revoking that device turns its push off too.
export default /* sql */ `
CREATE TABLE IF NOT EXISTS passkeys (
  id             bigserial PRIMARY KEY,
  user_id        bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id  text NOT NULL UNIQUE CHECK (length(credential_id) BETWEEN 16 AND 1400),
  public_key     bytea NOT NULL,
  counter        bigint NOT NULL DEFAULT 0 CHECK (counter >= 0),
  transports     jsonb NOT NULL DEFAULT '[]',
  device_type    text NOT NULL DEFAULT 'singleDevice' CHECK (device_type IN ('singleDevice', 'multiDevice')),
  backed_up      boolean NOT NULL DEFAULT false,
  aaguid         text,
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz
);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id);

CREATE TABLE IF NOT EXISTS webauthn_challenges (
  challenge   text PRIMARY KEY CHECK (length(challenge) BETWEEN 32 AND 200),
  purpose     text NOT NULL CHECK (purpose IN ('register', 'login', 'confirm')),
  user_id     bigint REFERENCES users(id) ON DELETE CASCADE,
  session_id  uuid REFERENCES sessions(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (purpose = 'login' OR (user_id IS NOT NULL AND session_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS webauthn_challenges_expiry ON webauthn_challenges (expires_at);

ALTER TABLE login_attempts ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'password';
ALTER TABLE login_attempts DROP CONSTRAINT IF EXISTS login_attempts_kind_check;
ALTER TABLE login_attempts ADD CONSTRAINT login_attempts_kind_check CHECK (kind IN ('password', 'code', 'passkey'));
ALTER TABLE login_attempts ADD COLUMN IF NOT EXISTS device text;
CREATE INDEX IF NOT EXISTS login_attempts_account ON login_attempts (account, kind, at);
CREATE INDEX IF NOT EXISTS login_attempts_device ON login_attempts (device, kind, at) WHERE device IS NOT NULL;

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device_hash text;
CREATE INDEX IF NOT EXISTS sessions_device ON sessions (user_id, device_hash) WHERE device_hash IS NOT NULL;

ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS session_id uuid REFERENCES sessions(id) ON DELETE SET NULL;
`;
