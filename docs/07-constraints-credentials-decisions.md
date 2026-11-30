# 7 · Constraints, credentials, dependencies and decisions

## 7.1 What's needed from you

Nothing here is needed to **start** building. Phases 0–2 run locally and in CI
with no accounts. Each item lists the phase that first needs it.

| # | Item | Needed for | Required? | Who does it | Notes |
|---|---|---|---|---|---|
| 1 | **Railway:** a new service + a new Postgres database in your Railway account | Phase 0 deploy | Yes, to use it anywhere but locally | You (I can't reach Railway from here) | Separate from Specular's and Ash Health's databases: the isolation requirement. |
| 2 | **A domain or subdomain** (e.g. `tasks.<your-domain>`) with HTTPS | Phase 3 (push, PWA install), Phase 6 (Google redirect + push channel) | Strongly recommended | You (DNS) | The Railway-provided `*.up.railway.app` HTTPS URL works too, but changing it later breaks push subscriptions and OAuth redirects. |
| 3 | **App password** (`APP_PASSWORD`) and **`SESSION_SECRET`** | Phase 0 | Yes | You (Railway variables) | A TOTP authenticator app (1Password, Authy, Google Authenticator) for the second factor |
| 4 | **Google Cloud project:** OAuth client (*Web*), Calendar API enabled, consent screen set to **In production** | Phase 6 | For Google Calendar only | You, with step-by-step instructions in Settings → Integrations | You could reuse Specular's project (it already has `GOOGLE_CLIENT_ID` for YouTube Analytics), but a **separate project is recommended** for isolation and a clean consent screen. |
| 5 | **Anthropic API key** | Phase 7 (AI extraction; optional parser fallback) | Optional | You (Settings → Integrations, sealed) | Same pattern as Specular and Ash Health. Usage is per extraction, roughly a cent or two each, depending on the model. |
| 6 | **Email provider** (SMTP, or a Resend/Postmark API key), plus optionally an **inbound address** for email-to-task | Phase 3 (digest email), Phase 7 (email-in) | Optional | You | Not needed for push or the bell. |
| 7 | **Off-site backup target:** S3-compatible bucket (e.g. Cloudflare R2) credentials, **or** Google Drive (`drive.file` scope), **or** Ash Health's Google Sheet Apps Script method | Phase 8 (Phase 0 has in-database snapshots) | Strongly recommended | You | See §7.6 |
| 8 | **Discord webhook URL** | Phase 3 | Optional | You | Only if you want notifications in Discord too |

VAPID keys (push), session signing and the calendar feed key are **generated
automatically**. You don't create them.

## 7.2 Dependencies

The same minimal set as Specular, plus two for features Specular doesn't have.
No ORM, no client framework, no CSS framework.

| Package | Runtime / dev | Why |
|---|---|---|
| `fastify`, `@fastify/cookie`, `@fastify/formbody` | runtime | As in Specular |
| `@fastify/multipart` | runtime | Attachment uploads (streamed, size-capped) |
| `@fastify/static` | runtime | `/public`: service worker, manifest, icons, compiled client modules |
| `pg` | runtime | As in Specular: raw parameterised SQL |
| `zod` | runtime | Input validation, rule schemas, the filter AST |
| `node-cron` | runtime | Job schedule, as in Specular |
| `@anthropic-ai/sdk` | runtime | AI extraction, via `askClaude()` / `modelFor()` |
| `typescript`, `tsx`, `@types/node`, `@types/pg` | dev | As in Specular |
| `@playwright/test` | dev | E2E scenarios S1–S12 |
| `fast-check` | dev | Property tests for the recurrence engine |

**Built in-house rather than added:** TOTP (RFC 6238, about 40 lines on
`node:crypto`), Web Push (ported from Ash Health, no library), fractional
indexing (about 60 lines), the recurrence engine (05 §5.3), the NL parser,
CSV, ICS read/write, and the zone layer.

## 7.3 Platform constraints to design around

| Constraint | Consequence | Design response |
|---|---|---|
| **No API reads personal iMessage, WhatsApp or SMS** | The app can't watch your messages | Capture by share sheet, iOS Shortcut, paste or forward. The *Check messages* routine is a checklist you tick. AI extraction works on what you hand it. |
| **iOS PWAs:** push only when installed to the Home Screen (iOS 16.4+); no Web Share Target; no background sync; storage can be evicted | Some conveniences are Android or desktop only | iOS capture uses **Shortcuts + an API token** (the Ash Health ingest pattern: works from the share sheet and Siri). The server is the source of truth. A first-run prompt explains *Add to Home Screen* for push. |
| **No background geolocation in PWAs** | No "remind me when I get home" | Location is a filter and batching aid (*Errands near*), not a trigger |
| **Google OAuth "Testing" status** issues refresh tokens that **expire in 7 days** | Calendar would silently disconnect weekly | Publish the consent screen to **In production** (unverified is acceptable for personal use, with a warning page at sign-in) |
| **Gmail read scopes are "restricted"** in Google's classification, with verification and assessment requirements for production apps | Reading your inbox through the Gmail API is heavy to set up properly | Email capture by **forwarding to an inbound address**, or a small **Gmail Apps Script** that posts chosen emails to `/api/capture` with a token. Both need no Google verification. |
| **Calendar push channels need a public HTTPS endpoint** and expire | No push in local development, and channels must be renewed | Polling is always on as the fallback, and a daily job renews channels |
| **Railway's disk is ephemeral** (Ash Health warns about exactly this) | Files on disk vanish on deploy | Everything in Postgres, including attachments (§7.4 D8) and backups |
| **One app instance runs the jobs** | Two instances (during a deploy overlap) could double-run jobs | Every job takes `pg_try_advisory_lock`, and every write is idempotent anyway (04 §4.3.7) |
| **The time zone database ships with Node's ICU** | Zone rule changes arrive with Node updates | Keep Node current. The DST test matrix catches regressions on upgrade. |
| **Temporal isn't unflagged on Node 22** | No built-in zoned date-time type | `zone.ts` on Intl, isolated for a later swap (05 §5.3) |
| **This cloud session** can't reach Railway, Google or your devices | Deployment, OAuth and push on real devices can't be verified here | Those steps are explicit manual acceptance checklists (06 §6.9, 08). Everything else is verified in CI. |

## 7.4 Architectural decisions and trade-offs

| # | Decision | Alternatives | Why this one | Cost accepted |
|---|---|---|---|---|
| D1 | **Server-rendered pages + small typed client modules** (no framework, compiled by `tsc`, no bundler) | React/Vite SPA; htmx; Specular's inline scripts only | Consistent with the ecosystem. Fast first paint. Works without JS for reading. One rendering path. The interactive parts (drag, palette, keyboard, offline outbox) are isolated modules. | Rich client views (timeline drag, board) are hand-written with Pointer Events. If one becomes unwieldy, that one view may become a self-contained component (an explicit escape hatch, decided per view). |
| D2 | **Relational Postgres, raw SQL** | JSONB documents (Ash Health); an ORM or query builder | The task graph is relational. The ecosystem writes SQL by hand with good conventions. | More SQL to write; mitigated by one file per area (Specular's layout) and DB tests on every query path. |
| D3 | **Occurrences are task rows, created lazily** | Pre-generated rows; a separate occurrence table | 04 §4.3.1 | `kind` filters in list queries |
| D4 | **In-house recurrence engine** with RRULE interop | rrule.js or similar | 05 §5.3 | Owning the date logic, mitigated by the test strategy (05 §5.14) |
| D5 | **Single owner, single tenant** | Multi-user with roles | A personal system. Isolation is a separate deployment. Every query is simpler. | A partner or assistant can't log in. Delegation reaches people by message, not by account (09 §9.3). Adding users later means adding an owner column everywhere: large, but mechanical. |
| D6 | **Server-side sessions + TOTP** | Specular's stateless HMAC cookie | Per-device revocation and a second factor, for personal data | One table lookup per request (indexed, trivial) |
| D7 | **In-process jobs + advisory locks** | A separate worker; a queue (`pg-boss`, Redis) | Matches the ecosystem (one process, `node-cron`). The volumes are tiny. | Jobs share the web process's CPU. Fine at this scale. |
| D8 | **Attachments in Postgres** (deduplicated, 25 MB cap each) | S3/R2 object storage from day one | Backups and restores are complete by construction. No second system to run. | Database size grows. Switch to `storage='object'` past about 1 GB total (the schema already allows it). |
| D9 | **Postgres full-text search + `pg_trgm`** | Meilisearch, Typesense | No extra service. Plenty for 100 k rows. | Ranking is less tunable than a search engine |
| D10 | **`node:test`** | Specular's custom harness; Vitest | Built in, and already used in Ash Health | Fewer niceties than Vitest |
| D11 | **Dark theme only** | Light + dark | Ecosystem consistency (`color-scheme: dark`). Every colour is a token, so a light theme is a contained later change. | No light mode at launch (asked in §7.8) |
| D12 | **Suggestions for anything that changes your plan** | Auto-apply AI and sync changes | Trust (principle 6) | One more tap. Per-link *auto* exists for calendar moves. |

## 7.5 Security model

**Assets:** personal tasks, people and contact details, appointments, notes,
attachments, Google tokens. **Attackers considered:** password guessing,
stolen session cookies, cross-site requests, injected content (a task title
or an ICS feed carrying script), SSRF through user-supplied URLs, prompt
injection through text handed to AI, and a leaked backup file.

| Control | Detail |
|---|---|
| Sign-in | scrypt password + **TOTP** (with 10 single-use recovery codes). Throttling as in Specular (10 per IP / 15 min, 200 global, persisted). `PASSWORD_RESET=1` escape hatch as in Ash Health. |
| Sessions | Random 256-bit token; only its SHA-256 is stored. `httpOnly`, `Secure`, `SameSite=Lax`, host-only cookie `ash_tasks_session`. Rotated at sign-in. 30-day sliding expiry. Per-device list and revoke, plus *sign out everywhere*. **Re-authentication (TOTP)** before: download backup, restore, change password, create an API token, connect Google. |
| CSRF | POST-only changes; a foreign `Origin` → 403 (Specular's hook); `SameSite=Lax` |
| XSS | `esc()` at output for every outside string; `safeUrl()`/`safeHref()`; `jsonForScript()`. **CSP:** `default-src 'self'; script-src 'self' 'nonce-…'; style-src 'self' 'unsafe-inline' fonts.googleapis.com; font-src fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'`. Uploaded files are served as `attachment` with `nosniff`. SVG is never served inline. |
| SQL | `$n` parameters only; identifiers from fixed lists; the saved-view AST compiler allow-lists fields and operators (04 §4.6) |
| SSRF | URLs fetched by the server (ICS subscriptions, link titles): `https` only, private and link-local IP ranges refused after DNS resolution, 10 s timeout, 5 MB cap, no redirects to refused ranges |
| Secrets at rest | Google tokens, API keys and webhook URLs are **sealed** (Specular's `seal()`; AES-256-GCM, key derived from `SESSION_SECRET`). Rotating the secret requires re-sealing (a documented script). |
| API tokens | Random, shown once, stored hashed, scoped (`capture` / `read` / `write` / `backup`), revocable, with last-used time |
| Webhooks | Google channel token verified. The email-in address carries a secret component. |
| AI | Only the text you submit is sent. Output is parsed against a zod schema and becomes **suggestions** only, never actions, so injected instructions inside an email can at worst propose a task you'll see. |
| Isolation | Its own Railway service, database, `SESSION_SECRET`, cookie name and (ideally) subdomain. No tables, keys or cookies shared with Specular or Ash Health. |
| Tests | *Every route is behind sign-in* (as in Specular), CSRF refusal, CSP header presence, escaping fuzz on titles, SSRF guard cases |

## 7.6 Backup, restore, import and export

**Layers of protection:**

1. **In-app snapshots** (from Phase 0, the Ash Health design): a logical JSON
   export of every data table, gzipped, SHA-256 de-duplicated (an unchanged
   database isn't stored twice). Taken every 3 h if anything changed, at every
   start (so before migrations), and before restore or import. Kept: everything
   from 2 days, daily for 30 days, weekly for 6 months, plus up to 30 pinned
   manual ones. Not included: sessions, tokens, sealed secrets, caches,
   `request_keys`, so a rollback can never lock you out.
2. **Off-site copy** (Phase 8, your choice in §7.1 #7): the latest snapshot is
   pushed nightly to R2/S3 or Drive, *or* pulled nightly by Ash Health's
   Google Sheet Apps Script through a read-only `backup`-scoped token. Settings
   shows the last off-site copy and warns after 48 h without one.
3. **Railway's own Postgres backups**, if your plan includes them: a third
   layer, not relied on.

**Restore:** pick a snapshot (or upload a file) → TOTP re-auth → the present
is backed up first → one transaction truncates data tables, re-inserts in
foreign-key order, resets sequences, and verifies table counts against the
snapshot's manifest → the activity log records it. **A restore drill runs in
CI:** seed → export → wipe → import → deep-equal.

**Export:** JSON (complete, with `schema_version`, re-importable), CSV per
entity (through `toCsv()`, which stops spreadsheet formulas, as in Specular),
and ICS. **Import:** this app's JSON (replace or merge, idempotent via
`source_ref`), tasks from CSV. Importers for Todoist, TickTick, Things and
Apple Reminders exports come in Phase 8 if wanted.

## 7.7 Configuration (the first `.env.example`)

```bash
# Required
DATABASE_URL=${{Postgres.DATABASE_URL}}     # its own database, not Specular's or Ash Health's
APP_PASSWORD=choose-a-long-password         # until a password is set in Settings
SESSION_SECRET=                             # 64+ random chars; also seals stored secrets
PUBLIC_URL=https://tasks.example.com        # OAuth redirects, push, links in notifications

# Defaults (all changeable in Settings)
OWNER_TZ=America/New_York

# Optional: each can also be set in Settings, where it's stored sealed
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
ANTHROPIC_API_KEY=
EMAIL_SMTP_URL=                             # or RESEND_API_KEY=
DISCORD_WEBHOOK_URL=

# Recovery
# PASSWORD_RESET=1                           # drops the Settings password; APP_PASSWORD works again. Remove after.
```

A test fails if the code reads a variable that isn't listed here (Specular's rule).

## 7.8 Open questions for you

Each has a recommended default, so building can start before they're answered.

| # | Question | Recommended default |
|---|---|---|
| Q1 | **Name** for the app (and wordmark)? | `ash/tasks` (matches `ash/health`) |
| Q2 | **Domain**? | `tasks.` subdomain of whatever domain Ash Health uses |
| Q3 | Confirm **single user**. Will anyone else (a partner or assistant) ever need to log in? | Single user (D5) |
| Q4 | Which **calendars** should be read, and may the app write **only** to its own blocks calendar? | Read your primary calendar + chosen others; write only to its own calendar |
| Q5 | **Phone or desktop first?** | Both, from Phase 1. The phone layout is checked in every PR (the ecosystem rule). |
| Q6 | **Light mode** needed? | No (D11) |
| Q7 | Which **notification channels**: push only, or also email or Discord? | Push + bell. Email for the weekly digest only. |
| Q8 | **Import** existing tasks from anywhere (Apple Reminders, Todoist, Specular's `#tasks`)? | None at launch. Manual capture during Phase 1 use. |
| Q9 | **Home time zone**, and how often you travel? | America/New_York (the ecosystem's zone); floating routines by default |
| Q10 | **Day rollover** hour? | 04:00 |
| Q11 | The optional **read-only Specular bridge** (show My Day's work hours in this app's capacity)? | Off (09 §9.4) |
| Q12 | **Off-site backup** target? | Cloudflare R2 (cheap, S3-compatible) or the Ash Health Sheet method you already know |
