# Security review (Phase 8)

The whole application was reviewed before release: authentication and
sessions, data access and isolation, everything that reaches out to the
internet, offline data, backups, AI, and Web Push (R22). Every finding is
listed below with its severity, the evidence and what was done.

## How it was reviewed, honestly

- **Four separate reviewers**, one per area: sign-in and sessions; data access,
  injection and attachments; outbound connections, OAuth, backups, offline data,
  AI and dependencies; Web Push. Each was a **separate agent session** of the same
  AI system that wrote the code. It was given the code and a threat model, **not the
  author's conclusions or test claims**, and told to verify in code and by running
  attacks. Every finding below was demonstrated against the running app, or is
  marked *from code*.
- **The author** fixed each finding and added a test that replays the attack
  (`test/security.test.ts`, `test/passkeys.test.ts`, `test/notify.test.ts`,
  `test/recovery.test.ts`).
- **A re-check** after the fixes: the sign-in reviewer re-ran its probes on
  Postgres 16 and confirmed AUTH-1 to AUTH-11. It also found four new issues
  in the passkey code (NEW-1 to NEW-4), which were then fixed in turn.
- **Independent implementations:** the Web Push messages are decrypted by
  `http_ece` (web-push-libs) and the VAPID tokens verified by `jose`, in CI.
- **`npm audit`:** 0 known vulnerabilities, production and development
  (December 2, 2026).

**What this isn't:** no human security firm or third-party auditor has reviewed
Ash Tasks. The reviewers were separate from the author's work, not independent
of its maker. If you want that assurance before relying on Ash Tasks for
something high-stakes, a third-party review is the step to add (it costs money,
and it's your call). This review is what a careful second and third pair of eyes
found, with the attacks run, not a certification.

## Threat model

An internet-facing server on Railway with one owner account. Attackers:
- anyone on the internet;
- someone with your password (phished or reused), or a stolen session cookie;
- a leaked API token;
- a site you visit (CSRF);
- a second account on the same server;
- hostile content in your data (a pasted email, a subscribed calendar, an attachment);
- someone with your backup bucket, or a backup file;
- someone with your lost device;
- a misbehaving push service or calendar host.

## Summary

| Severity | Found | Fixed | Mitigated | Accepted |
|---|---|---|---|---|
| Critical | 0 | 0 | 0 | 0 |
| High | 3 (AUTH-1, AUTH-2, NEW-1) | 3 | 0 | 0 |
| Medium | 16 | 14 | 2 (AUTH-4's remainder, EXT-4) | 0 |
| Low | 22 | 21 | 1 (EXT-6's remainder) | 0 |
| Info | 10 | 7 | 0 | 3 (DATA-9, EXT-9, EXT-10) |

**No critical or high finding is open.** The accepted ones are at the end,
each with its reason.

## Findings

Status: **Fixed** (the attack no longer works; a test replays it), **Mitigated**
(the risk is reduced, and what remains is stated), **Accepted** (left as is, with
the reason).

### Sign-in and sessions

| ID | Sev. | What was found | What was done | Evidence | Status |
|---|---|---|---|---|---|
| AUTH-1 | **High** | A right password cleared the count of wrong codes, so someone with your password could keep signing in and guessing codes (about 19,000 a day) | Wrong codes are counted apart from wrong passwords and never cleared by a right password: 5 per 15 minutes and 20 a day from strangers; a notice after the third | `security.test.ts` AUTH-1; re-check: 31 of 36 refused | Fixed |
| AUTH-2 | **High** | The limits were checked, then the attempt recorded: a burst of requests all got through (300 of 300 on Postgres) | `guarded`: each attempt is written as a failure under a lock *before* it's checked, then marked a success | `security.test.ts` AUTH-2 on both databases; re-check: 295 of 300 refused | Fixed |
| NEW-1 | **High** | A passkey added from a stolen session survived *sign out everywhere* and a password change | Adding a passkey needs a code typed for it; every passkey added is announced; the lockdown removes passkeys | `passkeys.test.ts` (code needed, lockdown) | Fixed |
| AUTH-3 | Med. | Changing the password wasn't throttled: a stolen session could guess the password and codes | Both checks go through `guarded` | `security.test.ts` AUTH-3 | Fixed |
| AUTH-4 | Med. | Strangers could lock you out with 40 requests an hour | A device you've signed in on has its own allowance; strangers can't use it up | `security.test.ts` AUTH-4 | Mitigated (fixed for devices you've signed in on; the remainder below) |
| AUTH-5 | Med. | X-Forwarded-For was believed whatever it said | Only `TRUST_PROXY_HOPS` proxies (1 on Railway) are believed | `security.test.ts` AUTH-5 | Fixed (Railway's hop count is a setup check) |
| AUTH-6 | Med. | A stolen session could quietly point Discord or push at the attacker; signing out didn't stop them; tokens never expired | Discord and push need a fresh code; push belongs to its session and stops when it's signed out or revoked; tokens can expire; one lockdown closes everything | `security.test.ts` AUTH-6 | Fixed |
| AUTH-7 | Med. | Finishing sign-in kept the same token (session fixation); password-only sessions lasted 90 days and were hidden | A new token when the second factor passes; partial sessions last 10 minutes and are listed; `__Host-` cookie on HTTPS | `auth.test.ts` (old token refused) | Fixed |
| NEW-2 | Med. | A known device's allowance outlived revocation, had no daily ceiling, and was silent | The lockdown forgets other devices; 20 wrong codes a day per known device; a notice on repeated wrong codes from any device | `security.test.ts` NEW-2 | Fixed |
| NEW-3 | Med. | Junk passkey answers could lock passkey sign-in for everyone | Answers to no challenge of ours aren't counted; known devices keep their allowance; 10 challenges a minute per address | `passkeys.test.ts` (throttling) | Fixed |
| AUTH-8 | Low | An encoded path (`/%61pi/…`) skipped the API hook (a forced sign-out without the CSRF header) | The hook uses the matched route | `security.test.ts` AUTH-8 | Fixed |
| AUTH-9 | Low | Sessions had no maximum life | 400 days from sign-in, however often used | `security.test.ts` AUTH-9 | Fixed |
| AUTH-10 | Low | `OWNER_PASSWORD_RESET` reapplied on every start and left other access in place | Once per password; turns off sessions, tokens, passkeys, the feed and Discord | `security.test.ts` AUTH-10 | Fixed |
| AUTH-11 | Low | Error logs held the address as sent (a feed secret, an OAuth code) and database errors with values | Logs carry the route pattern and the error's kind only | `security.test.ts` AUTH-11 | Fixed |
| NEW-4 | Low | Finishing sign-in two ways at once answered with a server error | The second is told it's already signed in | `security.test.ts` NEW-4 | Fixed |
| AUTH-12 | Info | scrypt below OWASP's baseline; length-only password rules; development defaults | scrypt p=3 (OWASP-equivalent), upgraded at sign-in; production requires its secrets and runs in production mode | `crypto.test.ts` | Fixed (rules: accepted, below) |

### Data access and injection

| ID | Sev. | What was found | What was done | Evidence | Status |
|---|---|---|---|---|---|
| DATA-1 | Med. | Change ids were global: one account could block another's capture by sending the same key first | Request keys are kept per account; capture ids include the account | `security.test.ts` DATA-1 | Fixed |
| DATA-2 | Low | An undo naming another account's change could mark its history | Scoped by account | `security.test.ts` DATA-2 | Fixed |
| DATA-3 | Low | A bare carriage return in a title could start a line of its own in calendar files | Every line break escaped, other control characters dropped | `security.test.ts` DATA-3 | Fixed |
| DATA-4 | Low | A title starting with `=` became a formula in a CSV | Such cells are saved as text, everywhere (`shared/csv.ts`) | `insights.test.ts`, `export.test.ts` | Fixed |
| DATA-5 | Low | A write-only token could read records through the changes' answers | It gets back only whether each change worked | `security.test.ts` DATA-5 | Fixed |
| DATA-6 | Low | A malformed reference reached the database (a server error, and the device's queue stuck) | Refused up front; value errors are permanent, never retried | `security.test.ts` DATA-6 | Fixed |
| DATA-7 | Low | Uploads sent at once could pass the space check together | One upload at a time per account | From code | Fixed |
| DATA-8 | Low | TLS to the database didn't check the certificate | `PGSSL=verify` checks it (Railway's private network needs none) | Configuration | Fixed |
| DATA-9 | Info | The private calendar feed carries task notes to whoever has the address | The lockdown and the reset turn it off; it's made with a fresh code | — | Accepted (it's your feed, by your choice) |
| DATA-10 | Info | A subscription was fetched before checking the limit; refresh was unthrottled | The limit is checked first; refresh at most once a minute | `ics.test.ts` | Fixed |
| DATA-11 | Info | Google's event link wasn't checked; one request could fan out heavily | Links must be https; 2,000 changes per request | `security.test.ts` | Fixed |

### Outbound connections, backups, offline data and AI

| ID | Sev. | What was found | What was done | Evidence | Status |
|---|---|---|---|---|---|
| EXT-1 | Med. | A hostile calendar feed of changed repeats got past the 5,000-row limit (53,637 rows); dropped events were never deleted | The limit covers changed repeats; a feed is read only to 20,000 events; dropped events purged after 30 days | `security.test.ts` EXT-1 | Fixed |
| EXT-2 | Med. | AI limits counted requests, not tokens: injected calendar text could make one request very costly | Each lookup capped (60 items, short titles), 3 lookups a round, 60,000 input tokens a request | From code (the real provider: R40) | Fixed |
| EXT-3 | Med. | Signing out or revoking a device didn't stop its push | Push belongs to its session | `security.test.ts` AUTH-6 | Fixed |
| EXT-4 | Med. | The device's copy is readable offline without signing in, indefinitely | Cleared after 14 days without the server; offline sign-out finished when back online | Client (`src/session.ts`) | Mitigated (below) |
| EXT-5 | Low | Signing out offline didn't sign out | Remembered, finished online; the app stays closed meanwhile | Client | Fixed |
| EXT-6 | Low | With write access to the bucket, an older snapshot could be put under a newer name; huge objects could exhaust memory; redirects followed | An uploaded backup shows its own date and contents before restoring; downloads capped at 300 MB and streamed; no redirects | `security.test.ts` EXT-6 | Mitigated (below) |
| EXT-7 | Low | Secrets could reach error logs | As AUTH-11 | — | Fixed |
| EXT-8 | Info | Production protections depended on the host setting `NODE_ENV` | `npm start` sets it | `package.json` | Fixed |
| EXT-9 | Info | One key does two jobs (backup encryption and file names); sealed values aren't bound to their row | — | — | Accepted (below) |
| EXT-10 | Info | Any port allowed on public hosts for calendar subscriptions | — | — | Accepted (below) |

### Web Push (R22)

Checked against independent implementations: every message decrypts with
`http_ece` at every size up to RFC 8291's limit; its output is byte-identical to
`http_ece`'s own encoder given the same keys; VAPID tokens verify with `jose`
and Node's own verifier. These run in CI (`test/notify.test.ts`, *Web Push
against independent implementations*).

| ID | Sev. | What was found | What was done | Status |
|---|---|---|---|---|
| PUSH-1 | Med. | Unusable keys or a long message threw, stalling every later delivery in a loop | Sending never throws: unusable keys turn the subscription off; messages shortened to fit; interrupted sends stop after six tries | Fixed |
| PUSH-2 | Med. | After `SESSION_SECRET` changed, the push key couldn't be opened and Discord stopped too | A new key is made and subscriptions are asked to turn push on again; Discord doesn't wait on it | Fixed |
| PUSH-3 | Low | A browser's keys weren't checked when push was turned on | Checked (on the curve, 16-byte secret), stored canonical | Fixed |
| PUSH-4 | Low | Messages up to 4,079 bytes allowed, over RFC 8291's 3,993 | 3,993 | Fixed |
| PUSH-5 | Low | Retry-After unbounded (a huge value broke a job) | Kept between a second and an hour; dates read too | Fixed |
| PUSH-6 | Low | A bundle retried as separate messages could show twice | Retried as the same bundle | Fixed |
| PUSH-7 | Low | A subscription made with an older key kept failing | 401/403 turn it off with the reason; the device replaces a stale subscription | Fixed |
| PUSH-8 | Low | 1 key in 256 lost a leading zero (stricter libraries refuse it) | Always 32 bytes | Fixed |
| PUSH-9 | Info | Pushes sent with a placeholder contact when `PUBLIC_URL` wasn't https | Production waits for an https `PUBLIC_URL` | Fixed |
| PUSH-10 | Info | The Topic could be worked back to a task and time | Keyed with the server's private key | Fixed |
| PUSH-11 | Info | Endpoint checks allowed user info and any port; redirects followed | Refused; no redirects | Fixed |

### Found by the author

| ID | Sev. | What | What was done | Status |
|---|---|---|---|---|
| A-1 | Low | A backup read each table separately, so changes made meanwhile could leave it naming a row it didn't hold (and fail to restore) | Backups and exports read one consistent view | Fixed (`recovery.test.ts`, on both databases) |
| A-2 | Med. | After `SESSION_SECRET` changed, the authenticator secret couldn't be opened and sign-in failed with a server error **before recovery codes were tried**: no way in but `OWNER_PASSWORD_RESET` (found while measuring performance) | An unreadable authenticator secret counts as "no app": recovery codes and passkeys still sign in, a warning is logged; docs/operations.md says how to set the app up again | Fixed (`auth.test.ts`; fails without the fix) |
| A-3 | Med. | After `SESSION_SECRET` changed, every app load failed (`/api/bootstrap` couldn't open the device-outbox key) | A new key pair is made, with a warning; what a device sealed to the old key is counted as unreadable, as before | Fixed (`outbox-seal.test.ts`) |

## Mitigated and accepted, with reasons

- **AUTH-4 remainder (Medium → mitigated).** On a device you've *never* signed in on, a stranger who floods sign-in attempts can make you wait 15 minutes. Mitigated: you can always use a device you've signed in on, a passkey, or wait. Removing it would mean trusting unknown devices more.
- **EXT-4 (Medium → mitigated).** The device's copy of your tasks isn't encrypted beyond what the browser and device do. Someone with your unlocked device, or its disk, can read it until it's cleared: after 14 days offline, when it next reaches the server signed out, or when you sign out. The device's own disk encryption and screen lock are the main protection. An app-level lock (a passphrase or passkey to open the copy) was not built: new features are frozen. It's a candidate for later.
- **EXT-6 remainder (Low).** The backup format doesn't bind a snapshot to its name in the bucket. Someone who can write to your bucket could put an older genuine backup under a newer name. A restore shows the backup's own date first, and the backup of the moment before every restore undoes it. Changing the format would make existing backups unreadable to older versions.
- **EXT-9 (Info).** One backup key encrypts files and names them, and sealed secrets aren't bound to their row. Changing either would orphan existing off-site files or sealed values, and the gain is defence in depth, not a fix for an attack.
- **EXT-10 (Info).** Calendar subscriptions may use any port on a public address. Only the signed-in owner can add one, and private addresses are refused.
- **DATA-9 (Info).** Your calendar feed carries what you put on your calendar to whoever has its address, which is its purpose. It needs a fresh code to make, and the lockdown turns it off.
- **Password rules (Info).** At least 12 characters, no single repeated character. A check against breached-password lists would send something about your password to an outside service, so it isn't done.

## What was checked and held

- Account isolation: a second account was refused all 70+ cross-account operations, and no row of one account points at another's.
- SQL: values always parameters; identifiers from fixed lists.
- XSS: none stored; strict CSP; attachments served sandboxed as downloads.
- CSRF: header plus origin on every cookie request; no CORS.
- SSRF and DNS rebinding (R37): private, link-local, metadata and every IPv6 form refused; the socket is pinned to the checked address; redirects re-checked; size and time caps.
- OAuth: Google's tokens sealed, never sent to a device, not in backups, revoked on disconnect, PKCE with one-time state.
- Backups: AES-256-GCM over the whole file; tampering, truncation and wrong keys refused; no credentials inside.
- AI: off until set up and consented to; signed-in sessions only; read-only lookups scoped to you; every change needs your approval; answers rendered as text.
- Secrets: production refuses to start without its keys; secrets sealed at rest; never logged.
- Dependencies: 0 known vulnerabilities.
