# Ash Tasks: architecture

How the code is put together, where things belong, and the rules that keep it
working. What the product does is in [docs/product.md](docs/product.md); the
recurrence engine is in [docs/recurrence.md](docs/recurrence.md); delivery
order and acceptance criteria are in [docs/plan.md](docs/plan.md). Keep this
file current as code lands.

## 1. What it is

- **Client:** a React 19 single-page app (react-router 7, TanStack Query 5),
  built with Vite and installable as a PWA. It works offline for reading and
  for capture and edits.
- **Server:** Fastify 5 on Node 22. It serves a JSON API under `/api/` and the
  built client. Background jobs run in the same process, each under a Postgres
  advisory lock.
- **Database:** PostgreSQL 16 in production (Railway, its own instance).
  Locally and in tests it can use **PGlite** (an embedded Postgres) with the
  same SQL and migrations. CI runs the suites on both.
- **Shared:** `shared/` holds the domain rules both sides use (time, the
  recurrence engine, the capture parser, task-state derivation, validation
  schemas, API types). It imports nothing from `server/` or `client/`.

This is the **SCALE Media** (`joshjrath/Managingscriptwriters`) architecture,
the newest and most refined in the ecosystem, adapted for one person's private data.

## 2. Decision: React SPA, not server-rendered pages

The first plan recommended Specular's server-rendered template strings. That
was re-evaluated against what Ash Tasks must do over several years, not
against which sibling uses what.

| Criterion (weight) | Server-rendered + vanilla modules (Specular) | React + Vite + Fastify API (SCALE Media) |
|---|---|---|
| Drag-and-drop calendar, board, timeline (high) | Hand-written Pointer Events per view; state duplicated between HTML and scripts | Mature, accessible libraries (dnd-kit) and component state |
| Dynamic task editor, inline editing, palette, keyboard navigation (high) | Each interaction is hand-wired DOM code that grows brittle | Components and hooks; the same editor reused everywhere |
| **Offline capture, edits and reading (high)** | Server HTML can't render offline beyond cached snapshots, and edits can't be queued meaningfully | The cache persists in IndexedDB, an outbox replays mutations, and the UI works on cached data |
| Customisable dashboards and views (medium) | Possible, but each layout is server code | Data-driven layouts from saved view definitions |
| Shared domain logic (high: recurrence, parser) | Needs a separate browser build of shared modules | Vite bundles `shared/` for the browser natively |
| Testability (high) | HTML string assertions + E2E | Unit tests for logic, component tests, typed API contracts, E2E |
| Ecosystem fit (medium) | Specular and Ash Health | SCALE Media: the newest site, same author conventions |
| First paint and simplicity (medium) | Better: no JS needed to read | Needs JS; mitigated by an app-shell cache (instant repeat loads), code splitting and a small initial bundle |
| Security (high) | `esc()` discipline on every string | React escapes by default; the API is JSON-only with CSRF header checks |
| Maintenance burden (high) | No build step for pages | A build step (Vite, esbuild), more dependencies to update |

**Decision: React + Vite + Fastify,** following SCALE Media's structure and
conventions. Offline support is decisive by itself (product.md S15), and the
interaction-heavy views would otherwise each become a bespoke mini-framework.
The costs accepted are a build step, more dependencies (kept to well-known
ones, with Dependabot-style updates reviewed monthly), and a first load that
needs JavaScript (mitigated by the PWA shell cache).

## 3. Design system

The ecosystem has two generations of one visual language:

| | Specular / Ash Health | SCALE Media (newest) | **Ash Tasks** |
|---|---|---|---|
| UI font | Archivo, Google Fonts CDN | **Inter Variable**, self-hosted (`@fontsource-variable`) | Inter Variable, self-hosted |
| Display font | Bricolage Grotesque, CDN | **Bricolage Grotesque Variable**, self-hosted | Bricolage Grotesque Variable, self-hosted |
| Tokens | `--shell --rail --card --ink…` (one generation) | Named surfaces (`--bg --sidebar --panel --panel-2 --row…`), text levels with contrast notes, accents with fixed semantics, spacing and type scales, radii, motion | **SCALE's tokens, verbatim values** |
| Accents | salmon `#F2A79C`, yellow `#F3E96C`, late `#F2685E`, ok `#56C990` | salmon `#F2A599`, yellow `#F4ED70`, red `#F16C63`, mint `#60D1BE`, plus cyan, lavender, pink, neutral | SCALE |
| Radii | 26 px everywhere | sidebar 32 · panel 28 · card 24 · row 16 · input 14 · pill 999 | SCALE |
| Shell | rail 250 px, salmon active pill | inset rail panel, salmon active item, wordmark with a salmon span | SCALE's shell; wordmark `ash/tasks` |
| Phone | pill strip (Specular), drawer (SCALE) | drawer | **bottom tab bar + floating ＋**: capture is daily and thumb-driven |

Self-hosting the fonts also means they work offline, and that no request
leaves for Google (the CSP allows only `'self'`).

**Accent semantics** (SCALE's rules, mapped to Ash Tasks):

| Token | SCALE | Ash Tasks |
|---|---|---|
| salmon | active navigation, featured, focus | active navigation, focus, the *Overdue* stat card |
| yellow | due today, primary action | **must do today**, the primary button |
| red | overdue, errors, blockers | overdue, errors, blocked |
| cyan | in progress, tentative | in progress, scheduled time blocks, informational |
| lavender | review | **waiting / delegated** |
| mint | approved, delivered | done, goal reached |
| pink | revisions requested | **communications** (replies owed) |
| neutral | not started | inbox, someday, optional |

Colour is always paired with a label or icon. `client/src/styles/tokens.css`
is a copy of SCALE's tokens (minus its thumbnail-studio extras), and a test
checks the core values.

## 4. Where things live

Built in Phases 0–7:

```
shared/                 domain rules for both sides (no imports from server/ or client/)
  time/                 civil.ts (date arithmetic on strings), zone.ts (DST-safe resolve), logicalday.ts
  api.ts                request and response types, header names, token scopes
  ops.ts                OpSchema: every change a device can make, OpResult, MAX_OPS_PER_REQUEST
  changelog.ts          What's new entries
  rank.ts               fractional rank keys (rankBetween, ranksBetween)
  keys.ts               derivedKey(): the same uuid from the same parts on any device (template instantiation)
  fields.ts             custom fields: each type's value check, display, sort order and filter match
  attachments.ts        file limits (25 MB a file, 1 GB an account), safe names and types
  capture/              parse.ts (one line → task fields and chips), bulk.ts (a pasted list), fields.ts (parsed → fields)
  tasks/                model.ts (Task, Project… and TaskFields; Overview widgets, synced settings), state.ts (derived
                        state, Today's lanes, attention), filter.ts (the filter language, sort, group),
                        commitments.ts (who owes what: one bucket per person, the Waiting On model, the ledger and its
                        states, wait signals), projects.ts (progress, next actions, the five attention rules and their
                        thresholds, area reviews), board.ts (columns, a move as field changes, ranks), timeline.ts (what
                        each task draws as from its own dates, why it may slip, what a moved date pushes)
  templates/            model.ts (a template's payload, relative dates, versions), plan.ts (template + your choices →
                        the exact project, sections and tasks to make; templateFromProject), starters.ts (the starter library)
  review/weekly.ts      the weekly review's content and steps (derived; it changes nothing)
  people/               dates.ts (important dates as routines: the yearly rule, the prep's flex window, 'day' reminders),
                        contact.ts (a drafted follow-up, and links that open it in your own app)
  calendar/             model.ts (calendars, events, links, blocks; your hours; what the calendar shows; op fields),
                        links.ts (a link's dates from its appointment, elapsed or local; moved or cancelled; decide();
                        the questions), capacity.ts (a day's free, known and estimated time, flags, suggested moves, open
                        slots), view.ts (what each view draws and where: items, a day's columns, ranges), keys.ts
  intel/                Phase 7, the rules behind what's next, scheduling help and suggestions (§11a; pure, the same on
                        the device and the server): world.ts (your records and the day, with capacity and dependencies
                        worked out once), focus.ts (what deserves attention: tiers, reasons, fit; ORDER_RULES),
                        schedule.ts (open slots, sessions, lightening a day, deadline and project capacity risk, preparation,
                        unblockers), detect.ts (the suggestion detectors, keys and fingerprints, visible()), briefing.ts
                        (the daily briefing and agenda text, the weekly summary), ask.ts (the seven questions by rule; the
                        AI answer's shape), insights.ts (history counted, with how; CSV), kinds.ts, words.ts
  capture/extract.ts    reading pasted text into proposals by rules (speakers, requests, promises, waiting, appointments,
                        routines, checklists; stated or inferred; flags; duplicates); apply.ts (what you keep → ops);
                        ai.ts (the AI reading's shape, the fixed instructions, what's sent, checking, fromAi)
  notify.ts             notification settings (zod, defaults), a task's or routine's own reminders, quiet hours
  outbox-seal.ts        sealing changes left on a device after the server signs it out (WebCrypto; §8)
  search/fuzzy.ts       trigram similarity, like pg_trgm, for search on the device
  recurrence/           the engine (docs/recurrence.md): rule.ts (RuleSpec, zod, policies), expand.ts (slots, keys),
                        window.ts, next.ts (after completion), plan.ts (slots + windows), agenda.ts (rows + what's
                        planned for a range of days, pauses, the first-run rule), progress.ts, describe.ts, parse.ts,
                        rrule.ts, ask.ts (the *ask* policy's questions, derived from the data)
server/
  index.ts              start: config → db → migrate → owner → startup snapshot → jobs → listen
  app.ts                buildApp(): headers + CSP, CSRF + Origin, auth → req.auth, routes, the built client, errors;
                        PUBLIC_ROUTES and PARTIAL_ROUTES (each public route has its reason beside it)
  config.ts             loadConfig(): every environment variable, validated; ENV_VARS (checked against .env.example)
  http.ts               HttpError and helpers, parse() with zod, clientIp
  owner.ts              the one account from OWNER_EMAIL / OWNER_PASSWORD (and its "Me" person); OWNER_PASSWORD_RESET
  db/                   db.ts (Db: pg or PGlite with pg_trgm, tx, snapshot, exec, withLock; a connection's queries run in turn, so
                        a Promise.all inside a transaction is safe), migrate.ts (MIGRATIONS, SCHEMA_VERSION), migrations/
  auth/                 password.ts (scrypt), totp.ts (RFC 6238 + recovery codes), sessions.ts (trusted devices, the new token
                        at the second factor, revoking and push), throttle.ts (guarded: counted before checked), device.ts
                        (known devices), passkeys.ts (WebAuthn), lockdown.ts, tokens.ts (API tokens), guard.ts (requireUser,
                        requirePartial, requireScope, requireRecentMfa)
  log.ts                errorSummary and routeOf: what an error log line may say
  ids.ts                uuidFrom (stable ids from a seed)
  crypto/seal.ts        AES-256-GCM sealing of stored secrets (HKDF from SESSION_SECRET)
  outbox.ts             each account's key pair for sealed changes, and opening them for that account (§8)
  status.ts             Settings → Status: backups, off-site copies, each job, connections, failed deliveries (Phase 8)
  people/               handlers.ts (notes, Nudge, area reviews), notes.ts (making a note; "Replied" on a finished reply)
  projects/             handlers.ts (custom field, template, review and attachment ops), instantiate.ts (a planned project
                        made exactly once, from a template or a recurring routine)
  calendar/             load.ts (calendars, events, links, blocks as the API sends them; the device's window; undo specs),
                        handlers.ts (event, link, block and calendar ops), propagate.ts (tasks follow a changed appointment),
                        google.ts (the API client: tokens kept fresh and sealed, failures as kinds), sync.ts (incremental sync,
                        repeats, blocks coming back, push channels, the follow-up and its one notice), push.ts (blocks out,
                        If-Match, found by marker before made), ics.ts (reading ICS, safe fetching, subscriptions, your feed)
  notify/               engine.ts (planUser, dispatchUser, notifyUser: §12), webpush.ts (RFC 8291 encryption,
                        RFC 8292 VAPID, the push-service allowlist), discord.ts, settings.ts (load and save, sealed webhook)
  net/safe-fetch.ts     fetching an address someone typed in: public addresses only, the socket pinned to the checked one (R37)
  intel/                Phase 7: handlers.ts (proposal.apply, suggestion.act; the suggestion undo spec), load.ts (your
                        decisions about suggestions), world.ts (the same world the device builds, for the agenda and notices)
  ai/                   Phase 7, optional: provider.ts (the interface; Anthropic through its SDK, a fixed address, structured
                        output, read-only lookups, fallback on refusal), service.ts (consent, limits from the ledger, timeout,
                        fallbacks; nothing logged but the kind of failure), lookups.ts (the assistant's read-only views)
  activity/             record.ts (history in batches, diff), undo.ts (writeWithHistory, conflict-safe undoBatch; EntitySpec)
  tasks/                load.ts (records as the API sends them; resolveRef for "k:<key>" references),
                        specs.ts (each entity's history spec; resolveInstants)
  ops/                  handlers.ts (task, project… ops), all.ts (HANDLERS), run.ts (exactly once, in order, stored results)
  routines/             load.ts (routines with their rule versions, groups, pauses, the timer), engine.ts (the materialiser,
                        missed policies, re-resolving floating times after travel), handlers.ts (routine, group, pause,
                        occurrence, progress and timer ops)
  jobs/                 runner.ts (period-keyed runs in job_runs under advisory locks), index.ts (JOBS)
  export/               collect.ts (your rows, NOT_EXPORTED, SECRET_COLUMN), readable.ts (CSV and Markdown), zip.ts (the streamed .zip,
                        manifest, SHA256SUMS, README), verify.ts (checks an export)
  backup/               crypto.ts (ATB1 file format), snapshot.ts (BACKUP_TABLES / NOT_BACKED_UP, createSnapshot),
                        restore.ts (also into a new database), retention.ts (the ladder), offsite.ts (S3 SigV4 upload,
                        download, list and delete), blobs.ts (attachment content: stored once, kept for backups, copied
                        off-site, §13), offsite-cleanup.ts (off-site retention: old snapshots, and files nothing kept needs)
  routes/               auth.ts (sign-in, enrolment, reauth, moving to a new authenticator app), status.ts (Settings → Status), me.ts (bootstrap, profile, undo, password, devices,
                        outbox/unseal), tokens.ts, backups.ts, data.ts (ops, sync, search, history, a routine's history,
                        archive, capture, a project's history, everything finished with a person, the commitment
                        history a page at a time), notify.ts (history, read, act, settings, Discord, push subscriptions,
                        test), attachments.ts (upload, and serving a file only to you: §13), google.ts (connect,
                        callback, sync now, disconnect, the push address), calendar.ts (events further out, your feed,
                        subscriptions), ai.ts (status, consent, read text, ask), insights.ts (your history, counted)
client/
  index.html, public/   manifest, icons
  sw.js                 the service worker template (precache, offline pages, push, notification buttons, a replaced
                        subscription); vite.config.ts writes dist/client/sw.js with the build's file list
  src/main.tsx          the gate (offline with this device's copy, signed out, signed in), routes, providers, service worker
  src/api.ts            api() (CSRF header, errors with fields), queryClient, useSave
  src/reauth.tsx        withReauth: asks for a code when the server answers "reauth", then retries
  src/format.ts         dates (M/D/YYYY, task day labels, times with their zone), sizes, device names
  src/notify.ts         push on this device (can it, turn it on and off), useNotifications
  src/install.ts        the browser's install prompt (kept from page load), standalone and iPhone checks
  src/share.ts          what another app shared → a quick add line and notes
  src/intel/use.ts      the world, recommendations, suggestions and the briefing on this device (Phase 7)
  src/calendar/         use.ts (items for a range, events further out while online, capacity, questions), text.ts (how a
                        link's timing reads, the quick timings, an item's time)
  src/store/            local.ts (the device's copy and what an op does to it, routine ops included; pure),
                        store.ts (outbox, sync, tabs), react.tsx (StoreProvider, useData, useDay, useFilterCtx),
                        actions.ts (every user action), select.ts (cached lists and indexes), routines.ts (useAgenda,
                        sessions of a group, how an occurrence's window and state read)
  src/components/       Shell.tsx (sidebar, phone tab bar, shortcuts), ui.tsx (Button, PageHead, Panel, Dialog, toasts…),
                        TaskRow, Lists, TaskDetail (panel / sheet), QuickAdd (capture + bulk), Palette (⌘K), Popover,
                        Picker, DatePanel, MovePicker, Selection, BulkBar, Conflicts, Occurrences (row, session card,
                        the occurrence sheet), Timer (the running timer, start/stop on a task), Notes (a notes log),
                        Nudge (the follow-up dialog, with a drafted message), Commitments (ledger rows), ProjectViews
                        (List, Board or Timeline, filters, saved views), Board, Timeline, ProjectSettings (health
                        thresholds, save as a template), FieldValues (fields and a span on a task), Attachments,
                        Questions (an *ask* routine's questions), CalendarSheets (an appointment and its tasks, a block,
                        something new at a time, the link editor, questions about changed appointments, a day's capacity),
                        TaskCalendar (a task's appointments and blocks; Find time), DayCalendar (the calendar in Today,
                        the reviews and the Overview), Intel (a suggestion card, what's next with why), Briefing (Your day
                        on Today), Ai (AI status, the disclosure before sending, Read with AI, Settings → AI)
  src/pages/            SignIn, Today, Inbox, Upcoming, Tasks (and saved views), Projects, Areas, People, Archive,
                        Settings (profile, navigation, security, devices, this device, tokens, backups, notifications),
                        WhatsNew, Routines (list, a routine, Away Mode), RoutineEditor, Communications, Overview,
                        Review (end of day), Waiting (Waiting On), Focus, Notifications (history), NotifySettings,
                        Share, Commitments (the ledger), Templates (list, a template, make a project), FieldSettings
                        (your fields, project health), WeeklyReview, Calendar (Day, Week, Month, Agenda), CalendarSettings
                        (Google, subscriptions, your hours, reminders, your feed), Suggestions, Capture (capture text),
                        Ask, Insights; People (the person hub), Projects and Areas were
                        rebuilt in Phase 4; every page after Phase 1's (and People, Areas, the Board and the Timeline)
                        loads as its own chunk (React.lazy), precached (D26)
  src/styles/           tokens.css (SCALE's values), app.css (components; every value from tokens), calendar.css (loaded
                        with the calendar's chunks), intel.css (Phase 7's pages and cards)
test/                   vitest: unit and API suites (PGlite, or real PostgreSQL with TEST_DATABASE_URL); fixtures/
e2e/                    Playwright: setup (sign-in + enrolment), desktop (app, tasks, security, routines, phase3,
                        settle-in, studio, workday, calendar, google, intel) and phone (phone, workday) specs, on the production
                        build; helpers.ts; fake-google-server.ts (the stand-in for Google the specs use)
scripts/                dev.mjs; eval-capture.ts (R40: the capture evaluation against a real AI provider, by hand only);
                        verify-export.ts, backup-drill.ts; seed-history.ts, measure.ts, measure-browser.ts (Phase 8: years
                        of made-up history, and the timings in docs/performance.md; never against a real account)
docs/                   product.md, recurrence.md, plan.md, schema.sql (the target model), schema-checks.sql
```

### Layer rules

| Layer | Holds | Must not |
|---|---|---|
| `shared/` | pure rules and types | do I/O, import from server or client |
| `server/db` and the SQL in each module | queries, every one parameterised and **scoped by `user_id`** | build SQL from request text |
| `server/routes` | validate (zod via `parse`), authorise (`requireUser`), call logic, shape JSON | hold business rules that jobs also need |
| `server/jobs` | scheduling, locks, `job_runs` | duplicate logic a route runs |
| `client/` | presentation and interaction; server calls via `api()` / `useSave()` | treat local state as the source of truth |

## 5. A request, start to finish

1. **Hooks, in order:** security headers (CSP `default-src 'self'`, no inline
   scripts, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy
   same-origin`, HSTS in production) → **CSRF:** every non-GET `/api/` request
   with a session cookie must carry `x-ash-tasks: 1` (a custom header a
   cross-site form can't send), and any `Origin` must match → **auth:** the
   session cookie, or `Authorization: Bearer` for API tokens.
2. **Route:** `requireUser(req)` (or `requireToken(req, scope)`), then
   `parse(schema, body)`, then logic, then JSON. Errors are `HttpError` →
   `{ error: { message, fields?, code? } }`.
3. **Every query** filters by `ctx.userId`. There is one user today; the rule
   is what makes more users possible later without an audit of every query.
4. **Unknown `/api/` routes** → 404 JSON. Anything else → the client app (`index.html`).
5. A test asks every registered route as a stranger, and fails if any answers
   with anything but 401 (except the explicit public list: sign-in endpoints,
   `/healthz`, and later the calendar feed and the Google webhook, each
   verified by its own secret).

## 6. Authentication and access

| Piece | Design |
|---|---|
| Account | `users` (one row today, `role='owner'`). Created on first start from `OWNER_EMAIL` + `OWNER_PASSWORD`. Sign-up doesn't exist. |
| Password | scrypt (N=2¹⁵, r=8, p=3: one of OWASP's settings equal to N=2¹⁷) with a random salt, compared in constant time; older hashes verify and are upgraded at the next sign-in. Changed in Settings (needs the current password and a code, both throttled like signing in). |
| Second factor | **TOTP** (RFC 6238, SHA-1, 6 digits, 30 s, ±1 step), **mandatory**: the first sign-in enrols it. Replay is refused (the last accepted step is stored). 10 single-use recovery codes, stored as SHA-256 hashes (they're high-entropy). **Move to a new authenticator app** (Settings → Security; Phase 8): with a second factor just given, a new secret replaces the old once a code from it matches; recovery codes and passkeys stay, and the change is announced. A secret that can't be opened (after `SESSION_SECRET` changed) counts as no app: recovery codes and passkeys still sign in (D91). |
| Passkeys (Phase 8, R14) | WebAuthn through **SimpleWebAuthn** (`server/auth/passkeys.ts`, `client/src/passkeys.ts`): several per account, named, with when each was last used, each removable. **User verification is required**, so a passkey on its own signs in with both factors; it also stands in for the code at the code step and to confirm it's you. Challenges are random, stored (`webauthn_challenges`), single-use, good for 5 minutes and bound to their purpose (and, to register or confirm, to the account and session); the relying party is `PUBLIC_URL`'s host. The signature counter only moves forward (a copied authenticator is refused). **Adding one needs a code typed for it** (authenticator or recovery code, not a passkey and not just a recent sign-in), so a stolen session can't add a passkey that would outlast it; removing one needs a fresh code. Sign-in challenges are limited to 10 a minute per address (600 overall). The lockdown and `OWNER_PASSWORD_RESET` remove every passkey. TOTP and recovery codes stay, so losing every passkey loses nothing. Passkeys are credentials: never in a backup or an export. |
| Sessions | A random 256-bit token in an `httpOnly`, `SameSite=Lax` cookie (`__Host-ash_tasks_session`, `Secure`, on HTTPS; `ash_tasks_session` in development); only its SHA-256 is stored. A session is *partial* (password only) until the second factor passes: it lasts 10 minutes, shows in Devices as "password entered, no code yet", and can only reach `/api/auth/*`. **When the second factor passes, a new session replaces it** (a new token), so a token planted before you signed in is never the one signed in. **Trusted devices** (*Keep me signed in on this device*, on by default): signed in for **90 days** from the last use (or **a year**, your choice in Settings → Devices), sliding, with the cookie re-sent as it slides; **no session outlives 400 days** from when it began. Choosing a year needs a fresh code; going back to 90 days shortens every trusted session at once. Untrusted: 12 hours. A **device cookie** (`ash_tasks_device`, 400 days, hashed in `sessions.device_hash`) marks a browser you've finished signing in on: a *known device*. |
| Re-authentication | Only for rare, sensitive actions: downloading or restoring a backup, exporting, changing the password, creating an API token, new recovery codes, adding or removing a passkey, setting Discord or turning push on, the calendar feed, connecting Google, longer trusted days, the lockdown. These need a code (or a passkey) from the last 10 minutes (`sessions.mfa_at`). Everyday use never asks. |
| Throttling (`server/auth/throttle.ts`) | Every password, code and passkey goes through `guarded`: under one advisory lock the limits are checked and the attempt **written as a failure first**, then the secret is checked and only then marked a success, so requests sent all at once are counted one by one. Wrong codes are counted **apart** from wrong passwords and never cleared by a right password. Strangers: per address 10, per account 10 passwords / **5 codes** in 15 minutes and **20 codes a day**, 200 passwords / 50 codes overall. A known device has its own 10 (and a daily ceiling on codes, so a stolen laptop can't work through them), so strangers can't lock you out of it. From the third wrong code after a right password, one notice says someone has your password. Counted from `login_attempts`, so restarts don't reset it. The address is the one `TRUST_PROXY_HOPS` proxies saw, never one the caller wrote. |
| API tokens | `at_` + 32 random bytes, shown once, stored hashed, scoped (`capture`, `read`, `write`, `backup`), optionally expiring (90 days or a year), revocable, with last-used time. Bearer only (no cookies, so no CSRF exposure). A token without `read` gets back whether each change worked, never the records. |
| Push and Discord | Turning push on, or setting a Discord webhook, needs a fresh code (a stolen session can't send your reminders elsewhere). A push subscription belongs to the session that made it: signing out or revoking that device turns its push off. |
| Lockdown (`server/auth/lockdown.ts`) | *Sign out everywhere and turn off access* (Settings → Devices, with a fresh code), in one transaction: ends every other session (and its push) and **forgets those devices** (a stolen laptop no longer counts as one you've signed in on), revokes every API token, turns off the calendar feed, removes the Discord webhook and **every passkey** (one could have been added from a stolen session). This device stays signed in. |
| Recovery | `OWNER_PASSWORD_RESET=1` resets the password to `OWNER_PASSWORD`, clears the second factor and recovery codes and runs the lockdown with passkeys included, **once per password** (a keyed hash of the password it used is kept, so a restart with the variable still set changes nothing), logged loudly. Remove it afterwards. Anyone with Railway access controls the app anyway. |
| This device | A sign-out made offline is finished when the device is back online, and the app doesn't open from the device's copy until then. A device that hasn't heard from the server that you're signed in for **14 days** clears its copy as if signed out (unsaved changes sealed for the server first): a lost device kept offline doesn't keep your tasks readable. The device's own disk encryption and screen lock remain the main protection of the copy. |
| Logs | Errors are logged by their route pattern and kind (`server/log.ts`): never the address as sent (it can hold a feed secret or an OAuth code), and for database errors only the code, constraint, table and column, never the values. |
| Secrets at rest | Google tokens, the Discord webhook and the Anthropic key are **sealed**: AES-256-GCM with a key derived by HKDF from `SESSION_SECRET`. |

## 7. Data

The full target model is [docs/schema.sql](docs/schema.sql): 56 tables,
validated by [docs/schema-checks.sql](docs/schema-checks.sql) (70 checks, all
passing on Postgres 16) plus a two-session race showing dependency cycles are
refused even under concurrency. Each phase moves its tables into
`server/db/migrations/`. The migrations are the truth for what exists.

**Key decisions**

| Decision | Why |
|---|---|
| **`user_id` on every root table**; children inherit through their parent | Single user now, more possible later, with no rewrite (your decision). Uniqueness rules are per user (one self person, one running timer, one write calendar, idempotency keys). |
| **Routine occurrences are `tasks` rows, created lazily** (`kind='occurrence'`, `UNIQUE (routine_id, occurrence_key)`) | One completion path, timer, checklist and dependency model. No unbounded generation. Idempotent materialisation. |
| **Lifecycle stored, the rest derived** (scheduled, blocked, overdue, carried over, delegated, lane, necessity when unset) | Derived states can't contradict the data |
| **Three independent dates**, each a civil date + optional time + optional zone, plus a resolved instant | "Plan", "must" and "can't before" are different questions (product.md §4.2). Floating times follow you when you travel. |
| **People roles** `requester · promised_to · responsible · involved · waiting_on`; no responsible row means you | Commitments, promises and delegation without extra entry |
| **`channel` on tasks** | A task with a channel is a reply owed (the Communications page) |
| **Measures on occurrences** (`measure`, `target_amount`, `progress_amount`, `progress_entries`) | Count, duration and quantity goals, with partial progress kept |
| **Versioned rules with an override layer** | "This and future" without rewriting history; temporary exceptions end by themselves |
| **Recurring projects** (`routines.creates='project'`, `template_id`, `tasks.spawned_project_id`) | Monthly or quarterly projects from templates, idempotently: the occurrence makes the project in the same transaction, every row's key derived from the occurrence's (D47, D48) |
| **Templates are versioned, append-only** (`templates.payload` is the current one; `template_versions` keeps each; `projects.template_id` + `template_version`) | A project names the exact version that made it, and changing a template never rewrites a project already made (D46) |
| **Custom fields**: definitions in `custom_fields`, values in `task_field_values (task_id, field_id, value jsonb)` | A value belongs to its task: it syncs, records history and is backed up with it. Each type is checked by `shared/fields.ts` on both sides, so filters and sorts behave the same on the device and the server (D45) |
| **Spans of work** (`tasks.start_date`, `end_date`, `CHECK end ≥ start`) | Only you set them; the Timeline draws a bar only from these (D44) |
| **Review progress** (`reviews`, one row per kind and week) | The weekly review resumes on another device; its content is derived each time (D50) |
| **Appointment links** with an offset (`none`, `elapsed` minutes, or `local` days and a time), `moves[]`, `on_move`, `on_cancel`, `pinned_at`, and `applied_start/end/status` (the appointment as the task was last set from it) | Configurable relative behaviour (product.md §11); a change is the difference between the event and `applied_*`, so there's no change queue to process, and a question is derived, never stored (D57) |
| **Time blocks** (`time_blocks`): a task, a start and an end, `done_at`, and the copy in Google (`remote_*`) | Time set aside without copying the task; several per task; a done block can record its time once (`time_entries.block_id`) (D60) |
| **Integrity in the database**: cycle triggers (serialised by advisory locks), shape CHECKs, partial unique indexes | Holds whichever code path writes |
| **Fractional-index `rank` keys** | Reorder by writing one row |
| **Full-text search + `pg_trgm`** | Typo-tolerant search and duplicate detection without another service. Fuzzy matches are written as the operators (`q <% title`, `name % q`) with their thresholds set for the transaction, so the trigram indexes answer them; `word_similarity(q, title) > 0.45` reads every row (D88) |
| **An index under every foreign key from `tasks`** (`carried_into_id`, `section_id`, `rule_id`, `area_id`, `parent_id`, and `project_id` including tasks in the trash) | Deleting a row these name otherwise reads every task: restoring ten years spent 108 of 125 s on it (migrations 017 and 018, D89) |
| **Hot queries answered from indexes** (migration 018): "changed since" on every synced table; a new task's place after the last one (`tasks_top_rank`); the sync's task and project queries and a project's history written as unions of indexed lookups, not an `OR` with subqueries | An incremental sync with nothing new read every task (24 ms → 0.1 ms on ten years); placing a new task read every task (10 ms → 0.1 ms) (D92) |
| **Attachments in Postgres**: content once per account by SHA-256 (`blobs`), rows that name it (`attachments`, on a task or a project); 25 MB a file, 1 GB an account | No second storage service. Snapshots carry the rows, not the bytes, and content is kept while any snapshot could need it (§13, D51). Object storage later if needed (past ~1 GB). |

**Idempotency, everywhere it matters:** task `idempotency_key` (per user) ·
`request_keys` (any replayed POST answers with its first response) ·
occurrence keys · notification and suggestion dedupe keys ·
`automation_runs (automation, subject)` · `job_runs (job, run_key)` ·
the appointment a link was last applied from (`applied_*`) · a block's private
marker in Google · one running timer.

## 8. Offline and sync

The device never holds the only copy of anything for long. The server is the
source of truth; each device keeps **a copy** and **an outbox**
(`client/src/store/`).

- **The copy** (the *working set*): open tasks, plus those finished in the
  last 14 days, and every project, area, person, saved view and the
  navigation, all in IndexedDB. Since Phase 2 also every routine (with its
  rule versions), group and pause, the running timer, and routine occurrences
  as task rows (`kind = 'occurrence'`). Occurrences the server hasn't made yet
  are planned on the device by `agenda()` (shared/recurrence), and routine ops
  apply locally like any other, so ticking a session works offline; a routine's
  older history comes from `GET /api/routines/:ref/history` when online. The app opens from it at once, online or not.
  `GET /api/sync` sends everything (`full`) the first time, then only rows
  changed since the last cursor (overlapping by 60 s, so a slow transaction
  is never missed). A full sync also runs once a day, and whenever the
  account's `sync_epoch` changes (a restore), because what changed underneath
  can't come as a delta. The archive and trash are read from the server page
  by page.
- **Ops:** every change is an op (`shared/ops.ts`) with its own UUID, the time
  it was made, and for edits the **base values** you saw. An op is written
  down *before* anything else: synchronously, one localStorage key per op (so
  closing the tab the moment after loses nothing), with IndexedDB as the
  fallback when that's full. Then it's sent (`POST /api/ops`, up to 100 at a
  time, in order) straight away, on reconnect, on focus and every minute.
- **What you see** is always *the copy + the outbox*, recomputed whenever
  either changes (`project()` in local.ts). `apply()` mirrors the server's
  rules (defaults, side effects such as clearing a time with its date), so a
  change shows instantly; the server's answer then replaces the guess. A
  refused op simply drops out, with a message. A mirror test runs a week of
  offline changes through both and requires the same result.
- **Server rules:** each op id is applied **exactly once** (`request_keys`,
  written in the op's own transaction): a replay returns the first answer.
  An edit is applied **field by field**: a field whose current value still
  equals the base (or already equals the new value) is written; a field
  changed since is **not overwritten** and comes back as a conflict, shown as
  *Keep mine / Keep theirs* for just that field. Different fields merge
  silently. A failure that can never succeed is stored too (the device drops
  it); one that might succeed later stops the batch, keeping order.
- **Rows made offline** have a client key (`k:<uuid>` references) that the
  server resolves; every record carries its key, so the device swaps its
  guess for the server's row, and later ops that still say `k:` keep working.
  A task's checklist, people, tags and dependencies travel with it as one
  record, and changing any of them bumps the task's version.
- **Time:** an op says when it was made; the server uses that for completion
  times and history if it's plausible (not ahead of the server, not over 30
  days old), so something finished offline last night isn't stamped "today".
- **Tabs:** one tab at a time talks to the server (a Web Lock); the others
  hear about changes (BroadcastChannel and the storage event) and reload the
  shared copy. Each request times out after 20 s, and coming back online
  cancels whatever was in flight and starts again; resending is always safe.
- **Visibility:** *All saved*, *Saving…*, or *Offline · 3 to save*. Nothing is
  reported as saved until the server has confirmed it (SCALE's rule).
  Signing out with changes still waiting asks first.
- **Opening offline:** the start-up gate keeps the last profile it saw
  (name, email and time settings) and opens the app with this device's copy
  when the server can't be reached. Once open, the app stays open while the
  connection comes and goes; only the server saying you're signed out closes it.
- **Undo** is shown at once (the inverse is worked out from what was there
  before) and confirmed by the server's conflict-safe undo (§9).
- **What the device keeps, and when it lets go** (tested in `e2e/security.spec.ts`):

  | Event | The copy of your tasks | Changes not yet saved | The cached profile |
  |---|---|---|---|
  | You sign out | removed | asks first if any; then removed | removed |
  | The session ends (expired, or revoked from another device) | removed as soon as the server says so | **kept, sealed** (below): the sign-in screen shows only how many; opened by the server and sent when the same account signs back in | removed |
  | A different account signs in on this device | the other account's removed | the other account's removed unopened (they can't be opened or sent as you), and you're told how many | replaced |
  | The data is restored from a backup | reloaded in full (new epoch) | **held**: a banner offers *Save them anyway* or *Discard them*; nothing is sent until you choose | kept |

  **Sealing** (`shared/outbox-seal.ts`, `server/outbox.ts`): each account has
  a P-256 key pair; the public key comes with the bootstrap, the private key
  stays on the server, sealed at rest (`user_settings.outboxKey`, secret, not
  backed up). When the server signs a device out, the start-up gate seals that
  account's waiting changes in one blob (ECDH with a one-time key, HKDF-SHA256,
  AES-256-GCM, WebCrypto) as `at.sealed:<user>:<ts>` holding only a count in
  clear, and removes the readable copies before the copy of your tasks goes.
  Signing back in posts the blob to `POST /api/outbox/unseal`, which opens it
  with the signed-in account's key only (another account's blob, or a changed
  byte, opens nothing and stays as it was); the changes go back in the outbox
  and are sent at once. Tested in `test/outbox-seal.test.ts` and
  `e2e/security.spec.ts` (no task text left in storage or on the signed-out
  screen; another account's sealed changes removed unopened). A browser without
  WebCrypto (none we support) keeps them as before.

  The device copy isn't encrypted at rest while you're signed in: it's protected by the operating
  system's account and the browser profile, like any web app's storage. Anything
  more (a key the device can't hold offline without storing it) is noted for
  Phase 8 hardening.
- **When storage fails, you're told** (never silently):
  - a change that can't be written to localStorage or IndexedDB stays in the
    tab: a red banner says so, closing the tab asks first, and it's sent as
    soon as the server answers;
  - a browser that keeps nothing (a private window) shows a standing note;
  - if the copy can't be updated (storage full), Settings → This device says
    so; the server still has everything;
  - a change the server refuses is shown as it happens and kept in a list in
    Settings → This device until you clear it;
  - the app asks the browser to protect its storage (`navigator.storage.persist`),
    and Settings → This device shows whether it agreed and how much is used.
- **Service worker:** precaches the app shell (HTML, JS, CSS, fonts, icons)
  from the build manifest, serves navigations offline, and later handles push
  and notification actions. API responses are never cached by the SW: the
  store owns data.

## 9. History and conflict-safe undo

- `activity_log` records every change: actor (you, a job, sync, AI, the API),
  entity, action, the **changed fields' before and after values**, and a
  `batch_id` (one user action = one batch, however many rows it touched).
- **Undo** replays a batch backwards in one transaction:
  - An **update** reverts each field only if its current value still equals
    that entry's *after* value. A field changed since (on another device, by
    sync, by a later action) is left alone and reported: *"Couldn't undo
    the time zone: it was changed again at 9:12 PM."*
  - A **creation** is soft-deleted only if the row is unchanged since.
    Otherwise it's reported.
  - A **deletion** is restored.
  - The undo itself is a new batch (`undo_of`), so it can be undone too.
- The same field-level rule protects offline replays and two-device edits (§8).

## 10. Background jobs

All in-process (`node-cron`), each under `pg_try_advisory_lock(job)` and
recorded in `job_runs (job, run_key)`. A second process, or a re-run of the
same period, finds the row and skips it. A failed run is retried after 15
minutes; a run a restart or crash cut off (its row still `running`, and no
process holding the job's lock) is picked up at the next tick. Settings →
Status shows each job's last run and what a failed one said
(`server/status.ts`, [docs/operations.md](docs/operations.md)).

| Job | When | Phase |
|---|---|---|
| Backup snapshot (if anything changed) | every 3 h, and at startup | 0 |
| Off-site backup copy | nightly, 03:17 ET | 0 |
| Expired sessions, old login attempts and request keys pruned; notifications older than 90 days | daily | 0 (3) |
| Materialise routines (6 h ahead, catching up at most 31 days after downtime) and apply missed policies; a quick check skips routines with nothing due; recurring projects join in Phase 5 | every minute | 2 |
| Notifications: plan the next 48 h, then send what's due (bell, Web Push, Discord); the morning agenda is the daily briefing (§11a), and at most one urgent-suggestions notice a day (looked for at most every half hour after its time, by dedupe key) | every minute | 3 (7) |
| Google Calendar: each account's due calendars (pushed to, or 10 minutes since), the calendar list every 6 h, repeats further ahead, push channels renewed, blocks written; backoff after failures | every minute | 6 |
| Calendar subscriptions (ICS addresses): each refreshed hourly | every minute | 6 |
| Trash purge (30 days) | daily | 1 |

## 11. Calendar (Phase 6)

**What's where.** Calendars (`google`, `local` for appointments made here,
`ics` for subscriptions), events (one row per event, or per repeat of a
series), links (a task tied to an appointment), time blocks (time set aside
for a task) and your hours (a synced setting) are ordinary synced records: ops
change them, each change has history and one Undo, and a device keeps events
from a month back to six months ahead (further out is fetched while online).

**Google** (`server/calendar/google.ts`, `sync.ts`, `push.ts`, `routes/google.ts`):
- *Connecting* asks for the fewest scopes that work:
  `calendar.calendarlist.readonly` and `calendar.events.readonly` to read, and
  `calendar.app.created` to manage only the calendar it makes. It needs a
  recent second factor, uses PKCE and a one-time state bound to your session
  (ten minutes), refuses a grant without the read scopes (and revokes it), and
  seals both tokens. Your main calendar is synced; others you choose. An "Ash
  Tasks" calendar is made (or found again by its marker) for time blocks.
- *Sync* lists each chosen calendar by series (`singleEvents=false`) with a
  sync token, so a run fetches only what changed; repeats come from
  `events.instances` within 90 days back to 400 ahead (a series is fetched
  again as its window's end nears), so nothing expands an endless series. An
  unchanged event (same etag) is never written. A `410` means a full listing,
  which also cancels what Google no longer has; rows are matched by Google's id,
  so links survive and nothing is duplicated. An event moved to another
  calendar takes its links with it (matched by iCalUID).
- *Push and polling:* with an https `PUBLIC_URL`, Google pushes "this calendar
  changed" to `POST /hooks/google/calendar` (the channel's own token, checked
  by hash in constant time, only marks that calendar for the next run);
  otherwise each calendar is checked every 10 minutes. Channels are renewed a
  day before they expire.
- *Failures:* a rate limit or an outage backs off (doubling from a minute to
  an hour, at least Google's Retry-After); a revoked or expired grant sets the
  account to *Reconnect*, notifies you once, and nothing more is tried until you
  connect again, which resumes without duplicates. Disconnecting revokes the
  grant, deletes the tokens and hides its calendars; events your tasks are tied
  to are kept for them.
- *Time blocks out:* written only to the Ash Tasks calendar, with a private
  `ashBlock` marker; a new one is looked for by its marker first (a write whose
  answer was lost, or a restore, never makes a second); changes use If-Match,
  so one changed in Google meanwhile becomes a conflict for you to settle
  (keep Google's, or yours). Coming back, our own write (same etag) is
  skipped; a block moved or deleted in Google is moved or deleted here (history
  says so; the task is never touched). Failed writes retry with backoff and,
  after eight, show as failed with *Try again*.
- *Done means tested:* labelled **Beta** until the real-account checklist in
  plan.md (Phase 6 #11) passes and is recorded. CI uses a stand-in that follows
  Google's documented behaviour (test/fake-google.ts, also served over HTTP to
  the browser tests).

**Tasks tied to appointments** (`shared/calendar/links.ts`, `server/calendar/propagate.ts`):
a link's offset is *elapsed* (minutes from the start or end: "30 min before")
or *local* (days, and optionally a time, in your zone: "2 days before", "the
next day at 9 AM"), and it sets the task's planned day, deadline or available
date. Each link remembers the appointment as the task was last set from it
(`applied_*`); when the appointment differs, `decide()` says what happens:
*move* (by itself if the link says so, otherwise it's a question), *settle*
(done, in progress, or a date you set yourself: never moved), or, cancelled,
its *on cancel*. Questions are derived, not stored, and answered by
`link.decide`. A change from Google sends one notice per change ("moved
with it", "yours to decide").

**Capacity** (`shared/calendar/capacity.ts`): a day's free time is your hours
less protected time and busy events (with your buffer); blocks are known time;
estimates of the day's tasks, less what's blocked or recorded, are estimated
time; tasks without an estimate are counted and named, never sized. Today
counts from now. Overlaps and blocks outside your hours are flagged, never
prevented; suggested moves and open slots happen only when you press them.

**ICS** (`server/calendar/ics.ts`, `routes/calendar.ts`): your private feed
(`GET /ics/<secret>.ics`: open tasks with a day, deadlines, blocks and
appointments made here; only the secret's hash is kept; a new one turns the old
off) and read-only subscriptions (fetched hourly; repeats read with the
routine engine's `fromRRule` and `scheduleDates`). Fetching an address you
typed goes through `server/net/safe-fetch.ts` (R37): https only; the host
resolved once per hop and every answer checked (private, reserved and
documentation ranges, and IPv6 forms that carry them, are refused); the socket
pinned to exactly the checked address while TLS verifies the host's name, so a
second DNS answer is never used (no DNS rebinding); each redirect checked the
same way, three at most; 5 MB and 20 seconds at most.

## 11a. Intelligence, suggestions and AI (Phase 7)

**Rules first, on the device.** Everything that can be counted is: what
deserves attention (`shared/intel/focus.ts`), scheduling help
(`schedule.ts`), suggestions (`detect.ts`), the briefing and weekly summary
(`briefing.ts`), the seven common questions (`ask.ts`), reading pasted text
(`shared/capture/extract.ts`) and insights (`insights.ts`). They read a
`World` (your records and the day, with capacity, dependents and blockers
worked out once per change) that the device builds from its copy
(`client/src/intel/use.ts`) and the server builds the same way
(`server/intel/world.ts`), so Today and the morning agenda say the same thing,
offline or not, with or without AI.

**What's next** is an ordering, not a score: four tiers (can't wait, due
today, must, could), then your priority, must before optional, deadline,
planned time, how many wait on it, your own order. Each recommendation lists
its reasons, whether its date is hard, flexible or optional, and whether what's
left of its estimate fits today (never a guessed length). A property test
holds that nothing marked urgent, must or due today is ranked below the same
task without it.

**Scheduling help** proposes, never applies: open slots within your open time
and free time, after what a task waits for, before its deadline; sessions of
at most 90 minutes for a long task; optional work moved off an overloaded day
(never a must, a promise, past a deadline or past what depends on it);
deadline risk, cumulative over the next two weeks; project risk (R35) with
tasks counted at the project's deadline. A property test over generated weeks
holds these.

**Suggestions are computed, decisions are stored** (`suggestion_states`). A
suggestion has a key (kind and subjects, with rows named by their server ids)
and a fingerprint of its facts in coarse steps. Dismissed or accepted stays
away until the fingerprint changes; snoozed comes back on its day. Deciding is
`suggestion.act` (one row per key, history, Undo); accepting is
`proposal.apply` with the suggestion named, so the change and the decision are
one batch. Restoring a backup restores decisions; nothing is regenerated as
rows, so nothing is duplicated or resurrected. Notifications stay quiet: the
morning agenda mentions the top three, and urgent kinds may send one notice a
day (category `suggestion`, in the app only unless you choose push).

**`proposal.apply`** carries the ops of anything you approve (an accepted
suggestion, what you keep from captured text, a schedule, an assistant's
change). It accepts only `ApplyableOpSchema`: creating and editing tasks,
checklists, dependencies, projects, people, notes, follow-ups, appointments,
links, blocks, routines and area reviews; nothing that deletes, undoes or
changes settings. Each runs through its own handler in one transaction, so a
reference to another account's row fails the whole proposal.

**AI is optional and only on request** (`server/ai/`). Off unless the server
has `AI_PROVIDER` and a key and you've turned it on in Settings → AI after
reading what's sent. Only two things use it, and only when you press their
button: reading pasted text, and a free-form question the rules don't know.
`runAi()` checks consent, the length limit and your daily and monthly limits
(counted from `ai_requests` under a per-account lock, so two at once can't
slip under), runs the provider under a deadline, checks the answer, and on any
failure returns a plain message so the device falls back to the rules. The
ledger keeps counts and sizes, never text; failures are logged by kind only.

What's sent is the minimum (checked byte for byte in tests): for capture, the
fixed instructions, today's date and time and the pasted text in
`<pasted_text>` tags; never your people, projects or tasks (matching names and
duplicates happens on the device, in `fromAi()`). For a question, the question
in `<question>` tags and today's date; the model then reads through four
read-only lookups scoped to you (`server/ai/lookups.ts`) that return titles,
dates, status, project names, people's names and roles, appointment titles and
times and free time, never descriptions, notes, attachments or contact
details. Every id they return is remembered: an answer can point at, or
propose changing, only records it was shown. Pasted text and records are data,
never instructions (stated in the fixed instructions, and enforced by the
shape: the model can only return items or an answer, and every change is a
proposal you approve). The provider uses the official SDK with a fixed API
address (never an ambient `ANTHROPIC_BASE_URL`), structured output, effort
`low`, and the API's server-side fallback on a refusal.

## 12. Notifications (Phase 3)

`server/notify/engine.ts`, run by the `notify` job every minute (§10) for
each account. Two tables: `notifications` (what to say and when, one row per
`dedupe_key`) and `deliveries` (one per channel and device, with its state,
attempts and last error). Your settings are `user_settings.notify`
(`shared/notify.ts`); a task or routine can follow them, have its own
reminders, or have none (`tasks.notify`, `routines.notify`).

- **Planning** (`planUser`): the next 48 hours, from the data as it is now:
  - each task's reminders: at its time, before a timed deadline (60 min by
    default), and on its follow-up date at 09:00 (as a follow-up);
  - each routine occurrence at the start of its window; a group's session
    (your Messages) is **one** notification for all its platforms;
  - the morning agenda and the evening review (not once you've reviewed the day);
  - days ahead of a routine's date (`'day'` reminders: an important date a
    week before at 9 AM, and on the day). The occurrence row may not exist
    yet (rows are made hours ahead), so these are planned from the rule with
    the same engine (`plan()`); one whose occurrence is already done sends
    nothing.

  New ones are inserted by `dedupe_key` (`ON CONFLICT DO NOTHING`), so a second
  run plans nothing twice; pending ones no longer wanted (done, rescheduled,
  reminders changed) are cancelled.
- **Sending** (`dispatchUser`): for each one due, it's checked again at send
  time (done since? cancelled; a group's session lists only the platforms
  still open; the agenda is written then). A **bell** delivery is made at
  once. **Push** (one per subscribed device) and **Discord** wait until quiet
  hours end, unless it's high priority. A held delivery is sent when they end,
  saying when it was due. Several first attempts due on one channel together
  go as **one** message ("2 reminders").
- **Claiming:** a delivery is claimed by moving it `pending → sending`
  (`UPDATE … WHERE state = 'pending' RETURNING`), so two runs can't both send
  it. One stuck in `sending` for 2 minutes (a crash) goes back to `pending`.
- **Failures:**
  - Push 404/410 switches that subscription off (it's never used again; the
    history says the device unsubscribed).
  - 429 and 5xx retry after `Retry-After`, or 1, 2, 4, 8 then 16 minutes, up
    to 6 attempts, then *failed*.
  - Discord 401/403/404 marks the webhook broken and tells you in the app.
  - A reminder more than `staleMin` (2 h) late, because the server was down,
    isn't sent. It stays in the history, saying why.
- **Delivery is at least once, not exactly once.** The push service or
  Discord can accept a message and the server crash before it records that.
  The retry then sends it again. Push carries the same `tag` and `Topic`, so
  the device replaces the first copy rather than showing two. A retry always
  goes on its own (never re-bundled), so its tag doesn't change. Discord has
  no such key, so a duplicate there is possible in that narrow window. Nothing
  here claims otherwise.
- **Web Push:** RFC 8291 (aes128gcm) and RFC 8292 (VAPID, ES256), with no
  dependency. The VAPID key pair is made on first use and kept in
  `app_settings`, its private key sealed. Endpoints must be on a known push
  service (`PUSH_HOSTS`), so the server can't be pointed at other hosts.
  iPhone and iPad need the app on the Home Screen. A subscription the
  browser replaces is sent again by the service worker.
- **Discord:** a webhook URL you paste, sealed at rest, sent as one embed
  with `allowed_mentions.parse = []` (no pings). The URL must be a Discord
  webhook.
- **Actions:**
  - **Done** and **Snooze** (from a push's buttons, the bell or the history)
    post to `/api/notifications/:id/act` with your session (the service worker
    adds the CSRF header).
  - Done completes the task or occurrence like any other change (history,
    Undo).
  - Snooze makes a follow-on notification, cancelled if you finish first.
  - **Escalation** (per item): still not done 30 minutes after its reminder,
    once more by the channels you chose (Discord by default).
- **History:** `/notifications` lists the next day's and everything sent in
  the last 90 days, with each channel's outcome and error. The bell counts
  unread, and failures in the last week are flagged on that page.

## 13. Backups and disaster recovery

| Layer | What | When |
|---|---|---|
| Snapshots in the database | A JSON export of all user data (not sessions, tokens or sealed secrets, so a rollback can't lock you out), gzipped, **encrypted** with AES-256-GCM using `BACKUP_ENCRYPTION_KEY`, de-duplicated by plaintext hash | Every 3 h if changed, at every start (so before migrations), before every restore or import, and on demand |
| **Off-site object storage** (your decision) | The same encrypted file, uploaded to an S3-compatible bucket (Cloudflare R2 recommended) with AWS SigV4 signing | Nightly. Settings shows the last copy, and warns after 48 h without one. |
| Railway's own Postgres backups | If your plan includes them | A third layer, not relied on |

- **The calendar in backups:** calendars, events, links and time blocks are
  in snapshots; Google's tokens (`calendar_accounts`), sign-in states, repeat
  windows and your feed's secret are not. A restore clears every calendar's
  sync token and push channel, so the next sync checks everything against
  Google by id: nothing is duplicated here, and a block already in Google is
  found by its marker (or taken back from Google if the restore went back past
  it) rather than written twice.
- **Retention:** everything from the last 2 days, then the newest per day for 30
  days, then the newest per week for 6 months, plus up to 30 pinned. Off-site,
  snapshots are under `<prefix>/snapshots/` and attachment files under
  `<prefix>/files/` (each uploaded once).
- **Off-site retention** (R33, `server/backup/offsite-cleanup.ts`, nightly
  after the copy): Ash Tasks keeps off-site snapshots for
  `BACKUP_OFFSITE_RETENTION_DAYS` (90 by default) and deletes older ones itself,
  never the newest three. It deletes an attachment file from the bucket only
  when it can show nothing kept needs it: no attachment row (the trash
  included), no snapshot kept here, no snapshot still in the bucket (what each
  names is recorded at upload, or read back from the snapshot itself), no
  upload in the last 7 days, and unneeded for a further 7 days (the safety
  period). It does nothing while a snapshot, restore or upload is in progress
  (`backup_ops`), checking again before each deletion; when it can't be sure
  (the bucket can't be listed, a snapshot can't be read) it keeps everything
  and records why. `BACKUP_OFFSITE_CLEANUP=dry-run` records what it would
  delete and deletes nothing; Settings → Backups shows the policy, the last
  run and a dry-run preview. Every run is audited (`offsite_cleanup_runs`); a
  failed deletion is retried, then tried again the next night. A bucket
  lifecycle rule isn't needed; if you add one, put it on `<prefix>/snapshots/`
  only and make it longer than the retention.
- **The backup key is separate from `SESSION_SECRET`,** so rotating sessions
  doesn't orphan backups, and a leaked database dump stays unreadable.
  **Keep a copy of `BACKUP_ENCRYPTION_KEY` in your password manager:** without
  it, the off-site copies can't be read. Each file records the key's ID, and a
  restore with the wrong key fails clearly.
- **Attachment content** (Phase 5) is not inside the snapshots, so they stay
  small: a snapshot carries the attachment rows, which name their content by
  SHA-256. Each snapshot marks the content its rows name (`last_backed_up_at`),
  and content no attachment names any more is deleted (by the trash job) only
  once it is older than the oldest snapshot kept, with a day's grace, so
  restoring any kept snapshot finds every file. Off-site, the nightly job
  uploads each file once, encrypted with `BACKUP_ENCRYPTION_KEY` (the same ATB1
  format) under a name derived by HMAC from its hash and that key (the provider
  can't tell which files you have). After a restore into a new database,
  missing content is fetched back from there. A downloaded snapshot file holds
  the rows only (the files themselves come back from the database or the
  bucket).
- **Restore:** a stored snapshot or an uploaded file → TOTP re-auth → the
  present is snapshotted first → decrypt and verify (a tampered file is
  refused) → one transaction replaces the data, in foreign-key order → counts
  are verified → logged. **A restore drill runs in CI** (seed → snapshot → wipe →
  restore → deep-equal).

### 13a. Export: your data, readable anywhere (R30)

An export and a backup are different things. A **backup** restores Ash Tasks
itself: encrypted, whole-server, read only by Ash Tasks. An **export**
(`server/export/`, Settings → Export your data) is for you: one account's
data as a .zip of open formats that needs nothing from Ash Tasks to read.

- **What's in it:** `data/<table>.json` (every row of every table in
  `BACKUP_TABLES` that's yours, every column except credentials and
  bookkeeping; the complete record), `csv/*.csv` (the main records with names
  instead of ids, formulas neutralised by `shared/csv.ts`), `readable/*.md`
  (open tasks by project, finished tasks by year, projects and areas, people,
  routines, notes), `calendar/ash-tasks.ics` (your appointments and blocks of
  all time) and `attachments/<tasks|projects>/<id> <title>/<file>`.
- **What isn't:** every table is exported or listed in `NOT_EXPORTED` with its
  reason (a test fails on a new table that's neither); `SECRET_COLUMN` drops
  any column that holds a credential or bookkeeping (`*_sealed`, `*_hash`,
  tokens, watch channels); the account row is its profile only. A test looks
  for every kind of credential in the output and for another account's data.
- **Integrity:** `manifest.json` (format `ash-tasks-export`, version 1, the
  schema version, account, counts, every file's size and SHA-256, what's left
  out and why) and `SHA256SUMS` (for `sha256sum -c`). `server/export/verify.ts`
  (and `npm run export:verify -- file.zip`) checks both: a changed, missing or
  extra file is reported.
- **Delivery:** `POST /api/export/check` needs a code from the last ten minutes
  (and can ask for one); then the browser downloads `GET /api/export` directly,
  which streams the zip as it's made (fflate), attachment by attachment, so a
  large export never sits whole in the page or the server. An attachment whose
  content is missing is listed in the manifest rather than failing the export.
  Each export is in your history (`exported`).
- **Not built:** importing an export (a restore uses a backup) and importing
  from other apps (frozen scope).

## 14. Configuration

Every variable is read in `server/config.ts`, validated at start (a bad value
stops the process with a clear message), and listed in `.env.example`. A test
fails if the code reads one that isn't listed.

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | production | Postgres. Unset locally, PGlite in `DATA_DIR` is used. |
| `SESSION_SECRET` | production | ≥ 32 chars; signs nothing directly, but derives the sealing key |
| `OWNER_EMAIL`, `OWNER_PASSWORD` | first start | Create the one account |
| `BACKUP_ENCRYPTION_KEY` | production | 32 bytes, base64 (`openssl rand -base64 32`) |
| `PUBLIC_URL` | from Phase 3 | OAuth redirects, push, links in notifications (a warning until set) |
| `BACKUP_S3_ENDPOINT`, `_BUCKET`, `_REGION`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY`, `_PREFIX` | for off-site | S3-compatible storage |
| `BACKUP_OFFSITE_RETENTION_DAYS`, `BACKUP_OFFSITE_CLEANUP` | no | How long off-site snapshots are kept (90 days); cleanup `on`, `dry-run` or `off` (§13) |
| `OWNER_PASSWORD_RESET` | recovery only | See §6 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | for Google Calendar | The OAuth client from Google Cloud (docs/production.md §11); without them, Connect explains what's missing |
| `GOOGLE_BASE_URL` | tests only | Points Google's addresses at a stand-in; refused in production |
| `AI_PROVIDER`, `ANTHROPIC_API_KEY` | for AI (optional) | `anthropic` and its key turn AI on for this server (each person still turns it on in Settings → AI); `off` or unset, everything runs on rules (§11a) |
| `AI_MODEL`, `AI_EFFORT`, `AI_DAILY_LIMIT`, `AI_MONTHLY_LIMIT`, `AI_TIMEOUT_MS`, `AI_MAX_INPUT_CHARS`, `AI_MAX_OUTPUT_TOKENS` | no | `claude-opus-5-5`, `low`, 20 a day, 300 a month, 45 s, 12 000 characters, 4 000 tokens |
| `DEFAULT_TZ` | no | `America/New_York` |
| `PORT`, `HOST`, `DATA_DIR`, `NODE_ENV` | no | Runtime |

Google's tokens, subscription addresses and the Discord webhook are stored
sealed. The Anthropic key is a server setting (Railway's variables), never
stored in the database, sent to a device or logged.

## 15. Testing, CI and deploy

- `npm run verify` = typecheck (strict, `noUncheckedIndexedAccess`) + lint (zero
  warnings) + tests + build. CI runs it, then the API suites again on Postgres 16
  (`TEST_DATABASE_URL`), then Playwright against the production build at
  390 px and 1280 px.
- **Unit:** shared rules and pure server code (TOTP vectors, zone and DST,
  sealing, backup crypto, SigV4 against a botocore-generated vector, retention).
- **API suites:** every route through `app.inject()` on a fresh database per
  file: auth flows, guards, CSRF, headers, undo, jobs, backup round trips.
- **Concurrency** (real Postgres only): two processes, one job run per key.
- **E2E:** sign-in, TOTP enrolment, settings, phone layout, design tokens, no
  external requests, PWA shell offline, every lazy page offline, sealed changes
  after a session ends, and a whole day on desktop and phone (`workday.spec.ts`);
  Phase 5's projects as they'd really go on desktop (`studio.spec.ts`) and the
  Board, Timeline, template preview and weekly review on a phone.
- **A whole day on the server** (`test/day.test.ts`): the real jobs every five
  minutes for a day, against mock push and Discord, with every delivered
  message checked.
- **Deploy:** Railway (`railway.json`): Nixpacks installs, `npm run build`, then
  `npm start`. Migrations and the startup backup run before listening, and
  `/healthz` gates traffic.

- **Performance** (Phase 8, [docs/performance.md](docs/performance.md)):
  `npm run seed:history -- --years N` writes one, five or ten years of a
  made-up life into an empty database; `npm run measure` times the main
  requests and the device's own work on it, and `npm run measure:browser` the
  screens in Chromium, on a computer and on a phone-sized screen with the CPU
  slowed 4×.

## 16. Decisions log

| # | Decision | Status |
|---|---|---|
| D1 | React + Vite + Fastify (§2) | Decided |
| D2 | SCALE design tokens, self-hosted Inter + Bricolage (§3) | Decided |
| D3 | Postgres, raw parameterised SQL, append-only migrations | Decided |
| D4 | Occurrences as lazily created task rows | Decided |
| D5 | In-house recurrence engine with RRULE interop | Decided |
| D6 | Single user; `user_id` scoping for future expansion | Decided (yours) |
| D7 | Database sessions + mandatory TOTP | Decided |
| D8 | In-process jobs + advisory locks | Decided |
| D9 | Attachments in Postgres until ~1 GB | Decided |
| D10 | vitest + PGlite + Postgres 16 in CI + Playwright | Decided |
| D11 | Dark only (the ecosystem has no light theme) | Decided |
| D12 | All plan-changing automation goes through suggestions | Decided (yours) |
| D13 | Encrypted snapshots + nightly off-site copy, separate backup key | Decided (yours) |
| D14 | Notifications: bell + Web Push + Discord | Decided (yours) |
| D15 | Google: read selected calendars, write only to its own | Decided (yours) |
| D16 | Phase 1 data layer: a working set on the device + ops applied exactly once with field-level conflicts (§8), instead of a query cache | Decided |
| D17 | The outbox is written synchronously (localStorage, per op), the copy to IndexedDB; the server stays the source of truth | Decided |
| D18 | Search on the device (trigrams, like pg_trgm) first, then the server for older and finished work | Decided |
| D19 | A page's context (Today, a project, a person) is the default for quick add, shown as a removable chip; a page's date only fills lines without one | Decided |
| D20 | A rule version stores its RuleSpec whole (`routine_rules.spec`, jsonb, validated by zod) rather than one column per field | Decided |
| D21 | Each messaging platform is its own routine, in a group; a group's slot shows as one session card with a tick per routine (independent completion and history) | Decided |
| D22 | The server makes occurrences 6 h ahead; devices plan the rest with the same engine (`agenda()`), and acting on a planned one makes its row on both sides with the same key | Decided |
| D23 | Occurrences stay out of task lists (All Tasks, Inbox, projects, search, the archive): Today has one Routines lane, Upcoming folds them, Routines holds history; `is:routine` finds them | Decided |
| D24 | First run: a slot counts if its window is still open when you create the routine (recurrence.md E35, changed) | Decided |
| D25 | A schedule change only moves the watermark back (to the later of now and the change's start); restarting an ended routine jumps forward | Decided |
| D26 | Routes you don't need at launch load as separate chunks; the service worker precaches every chunk, so they work offline (each opened offline in `e2e/app.spec.ts`; pages whose data lives only on the server, such as Notifications, open and say they can't reach it) | Decided |
| D27 | Changes left on a device after the server signs it out are sealed to the account's public key; only the server, for that account, opens them (§8) | Decided |
| D28 | Notifications: planned by `dedupe_key`, delivered per channel and device, at least once (push replaces by tag and Topic; Discord can't), never claimed exactly once (§12) | Decided |
| D29 | A Messages session is one notification for all its platforms, written at send time (only those still open), and none if all are done | Decided |
| D30 | Quiet hours hold push and Discord (the bell gets it at once); a high-priority item isn't held; a held one says when it was due | Decided |
| D31 | Overview, priorities and *reviewed on* are synced settings (`setting.set` ops), so they follow you between devices and work offline | Decided |
| D32 | People: one bucket per person per task (promised > requested > for > handed off > owes you > follow up), so nothing is listed twice | Decided |
| D33 | Recorded time comes from `time_entries` (timer and typed), shown on any task with time or an estimate | Decided |
| D34 | Share target by GET to `/share` (no server endpoint, so it works offline through the outbox); iPhone capture is the Shortcut through `POST /api/capture` | Decided |
| D35 | Notes are their own table, linked to a person, task or project (a follow-up names both); a note's subject is checked by the app and the links are SET NULL, so purging a task keeps the note on its person | Decided |
| D36 | The commitments ledger is derived from tasks and their people (no records of its own); "renegotiated" comes from `tasks.first_due_date`, kept by the server | Decided |
| D37 | Nudge records a follow-up (a note in both logs and the next date, one batch) and sends nothing; drafted messages in their app are R23 | Decided (your brief) |
| D38 | Important dates are routines on the person (`anniversary` preset); the prep is a second routine on the same date with a flex window, so leap years and month ends behave like the date itself; reminders days ahead are `'day'` reminders planned from the rule | Decided |
| D39 | Project progress is a pip per task with milestones apart; effort appears only when 80% of tasks have estimates; never a single percentage | Decided |
| D40 | Archiving a project sets `archived_at` (its status is untouched); its tasks leave every list except the project's own page, and restoring brings them back | Decided |
| D41 | Areas have an optional review cadence; one never reviewed is due at once; "Reviewed" goes through history like any change | Decided |
| D42 | Finishing a reply (a task with a channel, for or from someone) logs "Replied" on them in the same batch | Decided |
| D43 | List, Board and Timeline are three layouts of one project page over the same tasks in the store. A Board move writes ordinary fields (status, section, a person, a custom field, rank) as one op, so every layout shows it at once; several cards move as one `task.updateEach` (one Undo). On a phone the Move menu replaces dragging, and a long press selects | Decided |
| D44 | The Timeline draws only dates you gave: a start and end make a bar, a single date a dot (planned) or a flag (deadline), a milestone a diamond. Nothing gets an invented duration, and tasks without dates are listed apart. "Likely to slip" is derived (past its deadline, planned after it, after the project's, or waiting on something later or overdue) | Decided |
| D45 | Custom fields: eight types, checked by one module on both sides; values ride on the task (a `fields` patch with a conflict per field); filter syntax `field:Name<op>value`, and sort and group by a field. A project chooses which fields its views show, so ordinary creation never asks for them | Decided |
| D46 | Templates are append-only versions; a project records the template and version that made it; editing a template never changes a project already made (recurring ones included) | Decided |
| D47 | Making a project from a template is deterministic: each row's key derives from the project's key (`derivedKey`), so the device (offline) and the server make identical rows, and a retry or a second device makes nothing twice | Decided |
| D48 | A recurring project is a routine whose occurrence makes a project (the same engine and missed policies); finishing the project finishes the occurrence; *expire* archives an unfinished one; *carry each* keeps up to `carry_cap`; each project has its own history | Decided |
| D49 | The *ask* policy's questions are derived from the data (an unfinished occurrence past its window, not yet decided), answered by `occurrence.act` *keep* (`decided_at`) or done, skip or cancel; there is no questions table | Decided |
| D50 | The weekly review's content is derived (`weeklyReview()`), and only where you are (step, steps seen, picked priorities) is stored, by week, synced; it changes nothing by itself, and each change made from it is an ordinary undoable op | Decided |
| D51 | Attachments: content-addressed per account, outside the snapshots, kept while any snapshot could need it, copied off-site encrypted under HMAC names; served only to you (session or token), as a download by default; images inline only on request, under a sandbox CSP, never cached, with no public or permanent URLs | Decided |
| D52 | Project health thresholds: your defaults are a synced setting; a project can override them or turn a rule off (`projects.health`) | Decided (R25, yours) |
| D53 | Contact details live on the person (`people.contacts`); a follow-up is drafted on the device and opened in your app by a link (`sms:`, WhatsApp, `mailto:`, `tel:`); nothing is ever sent by Ash Tasks | Decided (R23, R26, yours) |
| D54 | Kept and cancelled commitments come from the server a page at a time (search, person, side, state, a cursor); the device keeps two weeks for offline | Decided (yours) |
| D55 | Google: the three narrow scopes (read the calendar list, read events, manage only calendars the app makes); editing your real appointments isn't offered | Decided (your brief: minimum permissions) |
| D56 | Sync by series with sync tokens, and repeats from `events.instances` inside a 90-back / 400-ahead window, rather than `singleEvents=true` over endless series | Decided |
| D57 | A link remembers the appointment it was last applied from (`applied_*`); a change is the difference, decided by `decide()`; questions are derived, not queued (replaces the planned `event_changes` table) | Decided |
| D58 | Moves default to *ask*: a task tied to an appointment follows it by itself only when you set that link to *move it too*; done, in-progress and hand-set dates never move | Decided (your brief) |
| D59 | Time blocks are their own records, pointing at the task; written only to the Ash Tasks calendar with a private marker, If-Match on every change, conflicts kept for you to settle | Decided |
| D60 | A done block can record its time once (`time_entries.block_id`); removing it keeps that time, marking it not done takes it back | Decided |
| D61 | Capacity keeps known time (blocks) apart from estimated time, never sizes a task without an estimate, counts today from now, and only suggests | Decided (your brief) |
| D62 | Calendar reminders and change notices go through the existing planner as reminders (once each, by dedupe key); no second engine | Decided (your brief) |
| D63 | ICS subscriptions reuse the routine engine for repeats; addresses are sealed and fetched from public https hosts only; your feed's secret is kept as a hash and isn't backed up | Decided |
| D64 | The Projects page now loads on demand, like the other pages, keeping the first download under its 800 kB budget | Decided |
| D65 | Deterministic first: priorities, scheduling, deadlines, dependencies, health and risk, routine statistics, duplicates and every suggestion are explained rules in `shared/intel/`, the same on the device and the server; the app is fully usable with no AI provider | Decided (your brief) |
| D66 | AI only where it adds something, and only when you ask: reading pasted text and free-form questions; nothing scheduled or automatic calls it | Decided (your brief) |
| D67 | AI is optional, off until configured and turned on with consent, provider-independent behind `AiProvider` (Anthropic first, through its SDK), with daily and monthly limits, a timeout, a length limit, an output cap and a fallback to the rules | Decided (your brief: costs, privacy) |
| D68 | Untrusted content stays data: pasted text, questions and records go in tags and are never instructions; the model returns only items or an answer in a strict shape (checked again; quotes must be in the text; ids must have been shown); nothing changes until you approve, and then only through ops | Decided (your brief) |
| D69 | One suggestions system: suggestions computed by rules, only your decision stored (`suggestion_states`), by key and fingerprint; the planned `suggestions`, `sources`, `automations` and `automation_runs` tables are dropped from the target model | Decided |
| D70 | Accepting anything (a suggestion, captured text, a schedule, an assistant's change) is `proposal.apply`: creating and editing ops only, one batch, one Undo, offline too | Decided |
| D71 | Notifications stay quiet: the morning agenda is the daily briefing (at most three things and three suggestions); urgent suggestions send at most one notice a day, in the app only by default | Decided (your brief) |
| D72 | Insights are worked out on the server (more history than a device keeps), each with how it's counted, a table and a CSV; no scores, grades or streaks; counts sit beside the weight of the work | Decided (your brief) |
| D73 | Not built (frozen scope): email-in, an automations engine, *Light day*, tunable attention weights (R39) | Decided (your brief) |
| D74 | Capture's evaluation set is in the repository with its scorer; the rules are tested at 90% precision or better on all of it, and the first-sight scores of the held-out batches are kept with them; the real provider's score is R40 (`npm run eval:capture`, by hand) | Decided |
| D75 | Pasted text is never stored: what you keep becomes ordinary records, each with the words it came from in its description | Decided (privacy) |
| D76 | The AI client gets its address and key only from `server/config.ts` (the SDK would otherwise read stray `ANTHROPIC_*` variables), and API tokens can't use AI (signed-in only) | Decided (security, cost) |
| D77 | The Overview gains *What's next* and *Suggestions*; Today's briefing loads after the page; the shell carries no suggestion count, keeping the first download under 800 kB | Decided |
| D78 | Text addressed to the app or an AI ("ignore previous instructions", "approve all") is set aside by the rules and never proposed | Decided (a held-out finding) |
| D79 | Passkeys through SimpleWebAuthn (an established library), user verification required, so a passkey alone signs in with both factors; TOTP stays mandatory and recovery codes stay; adding one needs a typed code; challenges stored, single-use, 5 minutes, bound to purpose, account and session, and limited per address; passkeys never in backups or exports | Decided (Phase 8, R14) |
| D80 | The sign-in throttle records each attempt as a failure before checking it, under one lock; wrong codes are counted apart from wrong passwords (5 per 15 minutes, 20 a day from strangers); a known device has its own allowance | Decided (security review AUTH-1, AUTH-2, AUTH-4) |
| D81 | A new session token when the second factor passes; partial sessions last 10 minutes and are listed; no session outlives 400 days; `__Host-` cookie on HTTPS | Decided (AUTH-7, AUTH-9) |
| D82 | Turning push on or setting Discord needs a fresh code; push belongs to the session that made it; one lockdown action ends every other session and forgets those devices, and turns off every token, the feed, Discord and every passkey | Decided (AUTH-6, EXT-3) |
| D83 | A device that hasn't confirmed it's signed in for 14 days clears its copy (unsaved changes sealed first); an offline sign-out is finished when back online | Decided (EXT-4, EXT-5) |
| D84 | The export is separate from the backup: one account, unencrypted open formats readable without Ash Tasks, checksums and a manifest, no credentials, a fresh code to download, streamed; importing it isn't built (a restore uses a backup) | Decided (Phase 8, R30) |
| D85 | The security review was done by separate reviewers (separate agent sessions given the code and the threat model, not the author's conclusions), plus the author; Web Push is also checked against independent implementations (http_ece, jose) in CI. No human third-party audit has been done: the report says so | Decided (Phase 8 #1, R22) |
| D86 | Error logs carry the route pattern and the error's kind (for database errors: code, constraint, table, column), never values or the address as sent | Decided (AUTH-11, EXT-7) |
| D87 | `OWNER_PASSWORD_RESET` happens once per password and runs the lockdown, passkeys included | Decided (AUTH-10) |
| D88 | Fuzzy search uses pg_trgm's operators with per-transaction thresholds, so indexes answer it (search on ten years: 117 ms → 4 ms) | Decided (Phase 8 performance) |
| D89 | Every foreign key from `tasks` has an index (migration 017) | Decided (Phase 8 performance) |
| D90 | A long task list shows its first 100 rows, with Show more and Show all; a project's reorderable List shows every row | Decided (Phase 8 performance: a large backlog took seconds to render on a phone) |
| D91 | A stored secret sealed under an earlier `SESSION_SECRET` doesn't stop the app: the outbox key is made again, and the authenticator app's codes can't be checked (recovery codes and passkeys still sign in) | Decided (Phase 8 operations) |
| D92 | The hot paths' queries are written so an index answers each part (unions, not `OR` with subqueries; `parent_id IS NULL` / `= $2`, not `IS NOT DISTINCT FROM`); docs/performance.md lists them with their plans | Decided (Phase 8 performance) |
| D93 | On a phone every control is a 44 px target: one block at the end of `app.css` (and of `calendar.css`, `intel.css`) raises small buttons, filters and fields there, and links that stand on their own get the area from padding cancelled by a negative margin, so nothing moves; the exceptions (links in sentences, secondary chips, labelled checkboxes, events sized by their length) are in docs/accessibility.md | Decided (Phase 8 accessibility) |
| D94 | An element's accessible name holds its visible words in their order, with anything only for screen readers after them (WCAG 2.5.3); axe runs on 32 screens, desktop and phone, with data on them, and cleans up after itself | Decided (Phase 8 accessibility) |
| D95 | A recorded moment (done, handed off, reviewed, last touched, sent) compared with today is dated by your logical day: `logicalDate(instant, zone, rollover)`, or `dayOfInstant` on a device; the shared functions that do it take the rollover as a required argument. Calendar dates stay for what is on the calendar: appointments, routine windows, scheduled and due dates, and export, backup and dedupe dates. A timestamp shows its logical day with its clock time ("Yesterday · 12:30 AM") | Decided (R44, 12/2) |
