# Ash Tasks: plan, decisions and acceptance criteria

## 1. Decisions made

| Topic | Decision | Where it lives |
|---|---|---|
| Name | **Ash Tasks** (wordmark `ash/tasks`) | everywhere |
| Users | Single user; every root row carries `user_id` so more users are possible later | ARCHITECTURE.md §6–7 |
| Repository | Private | your GitHub settings (see §2) |
| Hosting | Railway, its own service and its own PostgreSQL | ARCHITECTURE.md §15 |
| Time | America/New_York by default; logical day rolls over at **04:00** | recurrence.md §8 |
| Google Calendar | Read selected calendars; write only to its own *Ash Tasks* calendar by default | ARCHITECTURE.md §11 |
| Backups | Encrypted snapshots, plus a nightly encrypted copy in off-site object storage | ARCHITECTURE.md §13 |
| Notifications | In-app bell, Web Push, Discord | ARCHITECTURE.md §12 |
| AI | Every AI (and every other automated) change waits for approval | product.md §1 |
| Front end | **React + Vite + Fastify**, following SCALE Media, evaluated on merit | ARCHITECTURE.md §2 |
| Design | SCALE Media's tokens; Inter + Bricolage Grotesque, self-hosted | ARCHITECTURE.md §3 |
| Second factor | TOTP is **mandatory** (an authenticator app). Passkeys come in Phase 8, with the security review (R14, your decision 12/1) | ARCHITECTURE.md §6 |
| Notification volume | No hard daily cap for now; volume controls stay a possible enhancement once there's real use (R16, your decision 12/1) | product.md §14 |
| Notification delivery | At least once, never claimed exactly once: push replaces a repeat by tag; Discord can't | ARCHITECTURE.md §12 |

## 2. What still needs you

Nothing below blocks Phase 0 or Phase 1. Each item lists when it's needed.

| # | Item | Needed by | Why it's yours |
|---|---|---|---|
| 1 | **Make the GitHub repository private.** The session's GitHub access can't change repository settings: Settings → General → Danger zone → *Change visibility*. On GitHub Free, private repositories get 2,000 Actions minutes a month; this project's CI uses roughly 6 minutes per push. | Now | Privacy; only you can |
| 2 | **Object storage for off-site backups:** recommended **Cloudflare R2** (no egress fees; the first 10 GB a month are free). Create a bucket and an API token limited to it. Backblaze B2 or AWS S3 work the same way. | Before relying on the app day to day (Phase 1) | Cost, privacy and an account in your name |
| 3 | **Keep `BACKUP_ENCRYPTION_KEY` in your password manager.** Off-site copies can't be decrypted without it, by design. | When you deploy | Only you should hold it |
| 4 | **Domain and `PUBLIC_URL`:** e.g. `tasks.<your domain>` over HTTPS, set as `PUBLIC_URL`. Push needs it (and HTTPS); subscriptions and Google sign-in are tied to the address, so changing it later means turning push on again on each device. | **Now** (Phase 3's real-device checks) | Your DNS |
| 5 | **Discord:** a private channel and its webhook URL (Channel → Integrations → Webhooks), pasted in Settings → Notifications | **Now** (R18) | Your Discord |
| 8 | **The real-device checks** (Phase 3 #4, #5): push on desktop Chrome, Android Chrome and the iPhone Home Screen app; Done from an Android notification; the iPhone Shortcut. Steps: [production.md](production.md) | Before relying on notifications | Your devices |
| 9 | ~~Two decisions: passkeys (R14), a notification cap (R16)~~ Decided 12/1: passkeys in Phase 8; no cap for now | — | — |
| 6 | **Google Cloud project:** OAuth client, Calendar API, consent screen set to *In production* (step by step in [production.md](production.md) §11) | **Phase 6** (the real-account checklist, #11) | Your Google account |
| 7 | **Anthropic API key** (optional): only if you want *Read with AI* and *Ask with AI*. Set a monthly spend limit in the Claude Console too; the app's own limits are 20 requests a day and 300 a month unless you change them. Steps and the R40 check: [production.md](production.md) §8 | Whenever you want AI (everything works without it) | Cost on your account, and what's sent to a provider |

**Running costs, roughly:** a Railway service plus Postgres is about $5–10 a
month at personal scale (usage-based), R2 is likely $0 at this size, and
Anthropic usage is pay-per-use, only when you press an AI button, and never
past the limits you set (none at all if you don't add a key).

## 3. Phases

The **whole system** is delivered in nine phases. Phasing sets the order, not
the scope: the schema, layout and navigation are designed for everything from
Phase 0. Each phase ends usable, and from the end of Phase 2 you can live in it.

```
P0 Foundation → P1 Tasks, capture, offline → P2 Routines, Today, Communications → P3 Notifications & PWA
                                                     ├→ P4 People & commitments
                                                     └→ P5 Projects, templates, weekly review
                                        P3 + P5 → P6 Calendar & Google → P7 Intelligence → P8 Security & production readiness
```

### Definition of done (every phase, every PR)

- `npm run verify` passes (typecheck, zero-warning lint, tests, build). The API
  suites also pass on Postgres 16, and Playwright passes at 390 px and 1280 px.
- Every API route still refuses a stranger. All queries are scoped by `user_id`.
- Phone first: every new screen is used at 390 px with no sideways scroll,
  44 px touch targets and visible focus.
- A What's new entry for anything you'd notice. ARCHITECTURE.md is updated
  when where things live changes. Migrations are additive.
- No placeholder screens: a section appears in the navigation only when it works.
- An external integration is called working only after its real-world check has passed and been recorded.

---

### Phase 0: Foundation

**Goal:** a deployable, secure, installable shell in the ecosystem's look that can't lose data.

**Scope:** the project scaffold (SCALE's structure); config validation; the Db
interface (pg + PGlite) and migrations; owner bootstrap; scrypt passwords;
database sessions; mandatory TOTP with recovery codes; throttling; devices;
API tokens; CSRF, CSP and security headers; the route guard; history with
conflict-safe undo; the job runner; encrypted backups (snapshot, retention,
download, restore, upload-restore, off-site uploader); `/healthz`; the client
shell (tokens, fonts, sidebar, phone tab bar, sign-in, enrolment, Today home,
Settings: profile and time, security, devices, tokens, backups, What's new);
manifest, icons and an app-shell service worker; CI; Railway config.

**Acceptance criteria**
1. With only `DATABASE_URL`, `SESSION_SECRET`, `OWNER_EMAIL`, `OWNER_PASSWORD`
   and `BACKUP_ENCRYPTION_KEY`, a fresh start migrates, creates the one
   account, takes a startup snapshot and serves the app. `/healthz` → 200.
   Starting again creates nothing new.
2. The first sign-in requires enrolling TOTP before anything else is
   reachable. A wrong or replayed code is refused. Each recovery code works exactly once.
3. 10 failed attempts from one IP (or for one account) in 15 minutes → the
   next is refused with a wait time, and this survives a restart.
4. Settings → Devices lists sessions. Revoking one signs that browser out on
   its next request. *Sign out everywhere else* keeps only the current one.
5. Every API route except the public list answers 401 to a stranger, and 401 or
   403 to a password-only (partial) session (automated over all registered routes).
6. A cookie-authenticated POST without the CSRF header, or from another
   origin → 403. Responses carry the CSP, `nosniff`, `frame-ancestors 'none'`
   and `Referrer-Policy`.
7. An API token with scope `read` works as a Bearer token for a read endpoint,
   is refused for anything outside its scope, and stops working when revoked.
8. **Conflict-safe undo:** changing your time zone and undoing restores it
   exactly. Changing it twice, then undoing the first change, leaves the
   second change in place and reports why.
9. **Backups:** the startup snapshot is encrypted (no plaintext in the stored
   bytes). Restoring a snapshot into a wiped database deep-equals the original.
   A tampered file or the wrong key is refused. A restore first snapshots the
   present. Retention keeps exactly the documented ladder (fake-clock test).
10. **Off-site:** the S3 uploader's SigV4 signature matches an independently
    generated vector (botocore). With the bucket variables unset, the nightly
    job records *not configured* and does nothing. The real-bucket check is
    recorded once you provide credentials (§2 #2).
11. The job runner records one run per job and period. A second process asking
    for the same period skips it (real Postgres test).
12. **Design:** the core tokens equal SCALE's values. Inter and Bricolage load
    from this site, and no request leaves for any other host (Playwright).
13. **Phone:** sign-in, enrolment, Today and Settings at 390 px have no
    sideways scroll and use the tab bar. Touch targets are ≥ 44 px.
14. **PWA:** the manifest is valid and the service worker installs. With the
    network off, a reload shows the app shell and a clear *offline* state.

**Status: approved** (13 of 14 criteria met; #10 stays open until the real off-site round trip). The results against each criterion:

| # | Result | Evidence |
|---|---|---|
| 1 | ✅ | `test/auth.test.ts` (account created once), the e2e server starts on an empty database, `/healthz` in `test/guard.test.ts` |
| 2 | ✅ | `test/auth.test.ts`: enrolment required, a replayed code refused, a recovery code accepted once |
| 3 | ✅ | `test/auth.test.ts`: the 11th try → 429 with Retry-After, still refused after a restart, per account too |
| 4 | ✅ | `test/auth.test.ts`: list, revoke one (signed out on its next request), sign out everywhere else |
| 5 | ✅ | `test/guard.test.ts` asks every registered route as a stranger and as a password-only session |
| 6 | ✅ | `test/guard.test.ts`: missing header → 403, foreign Origin → 403, headers on every answer |
| 7 | ✅ | `test/guard.test.ts`: a read-scoped token works, is refused elsewhere, and stops working when revoked |
| 8 | ✅ | `test/undo.test.ts` and e2e: exact undo; a later change to the same field is kept, and the reason is shown |
| 9 | ✅ | `test/backup.test.ts`: no plaintext; restore deep-equals (plus its own history entry); restore into a new database with different ids; tamper and wrong key refused; safety snapshot first; retention ladder |
| 10 | ⏳ **open** | The code is done (`test/offsite.test.ts` matches the botocore signature exactly; not-configured is recorded as skipped). The criterion stays open until a real encrypted backup has been **uploaded** to your bucket, **downloaded** back, **decrypted**, and **restored** successfully, with the result recorded here (§2 #2). |
| 11 | ✅ | `test/jobs.test.ts`: one run per period, retry after 15 min, and two real processes on PostgreSQL → one runs, one skips |
| 12 | ✅ | `e2e/app.spec.ts`: computed tokens equal SCALE's, both fonts load from this site, zero requests to any other host |
| 13 | ✅ | `e2e/phone.spec.ts`: 390 px, no sideways scroll on every page, tab bar pinned to the bottom, 44 px targets |
| 14 | ✅ | `e2e/app.spec.ts`: valid manifest and icons, the service worker takes control, an offline reload opens the app (since Phase 1, with this device's copy of your tasks, saying *Offline*), and it reconnects by itself |

Not verifiable from this environment, so not yet claimed: deploying to your Railway
project, and the real off-site bucket. Both are steps for you (§2).

### Phase 1: Tasks, capture and offline

**Goal:** capture, plan and finish one-off tasks from your phone, online or not.

**Scope:** tasks with all core fields, including the **three dates**, necessity,
channel, people roles (including **promised to**), subtasks, checklist,
dependencies, tags, notes log, attachments, estimates and the timer · quick
add with natural language · **bulk multiline capture** · Inbox · Today v1 (the
five lanes for tasks) · Upcoming · All Tasks with filters and bulk actions ·
task detail with progressive disclosure · areas and basic projects ·
**saved views** and **customisable navigation** · search and the command
palette · **offline outbox and field-level sync** · undo everywhere · Archive and Trash.

**Acceptance criteria**
1. A title-only quick add appears in < 100 ms (optimistic) and is confirmed in < 500 ms.
2. The parser golden set (≥ 200 phrases) passes, including the three dates
   (`after 3/1`, `tomorrow 3pm`, `by fri 5pm`), `for @Mom` (promise),
   `from @Mom` (request), `ask @Sam to …`, `on whatsapp` (channel), `!must`.
   No word is ever dropped (property test).
3. **Bulk capture:** 12 pasted lines (with bullets, two indented lines and one
   `Heading:`) preview as 12 rows with the right nesting. *Apply to all* tokens
   apply to every row. Saving creates them in one batch, one Undo removes them
   all, and replaying the save creates nothing more.
4. A task scheduled yesterday without a deadline shows as *carried over*, not
   overdue. One available from tomorrow is hidden from Today and visible in All Tasks.
5. **Today lanes:** a fixture of 30 tasks lands each in exactly one lane, as
   the rules in product.md §5.1 specify, and each Now item shows its reason.
6. **Offline:** with the network off, create 3 tasks, complete 1 and edit 1.
   Back online, exactly those changes exist, even after a forced double replay.
7. **Conflicts:** an offline edit of a field that was changed meanwhile on
   another device is not applied, and the field-level choice appears. An
   offline edit of a different field merges silently.
8. Bulk-editing 50 tasks undoes in one step. Undo never overwrites a later
   change to the same field.
9. Search finds `renew pasport` → *Renew passport*. `area:Home due:<7d -is:done`
   equals the same saved view. Saved views can be pinned, and the navigation
   can be rearranged, with both following you to another device.
10. Phone: capture, complete, reschedule and open detail are reachable with
    one thumb at 390 px. The ＋ button is always within reach.

**Status: approved (12/1/2026).** All 10 criteria are met. What moved
to a later phase, and why, is listed under the table.

| # | Result | Evidence |
|---|---|---|
| 1 | ✅ | Measured in Chromium against the production build (10 runs): a title-only quick add shows in **4.7 ms** median (8 ms max) and is confirmed by the server in **26 ms** median (71 ms max). On Railway, add one network round trip to the second figure. |
| 2 | ✅ | `test/capture.test.ts`: 108 realistic phrases plus every date form with every marker (≥ 200 in all), the three dates, `for @Mom` (promise), `from @Mom` (request), `ask @Sam to …`, `on whatsapp`, `!must`; a property test (2,000 runs) shows no word is ever dropped. "Get … from @Landlord" is *with*, not a request (found while using it). |
| 3 | ✅ | `test/tasks-api.test.ts` (#3): 12 lines with bullets, two indented lines and a heading parse with the right nesting; *apply to all* fills every line (a line's own words win); one batch; one Undo removes them all; replaying the save, or resending it under a new id, adds nothing. `e2e/tasks.spec.ts`: the same through the UI, headings becoming sections of the project. |
| 4 | ✅ | `test/tasks-logic.test.ts`: scheduled yesterday → *carried over*, not overdue; available from tomorrow → not on Today, listed in All tasks (`is:later`). |
| 5 | ✅ | `test/tasks-logic.test.ts`: a 30-task fixture, each in exactly one lane or deliberately not shown, with each item's reason. |
| 6 | ✅ | `test/tasks-api.test.ts` (#6): 3 new, 1 finished, 1 edited, sent twice, arrive exactly once (same answers, no extra history). `e2e/tasks.spec.ts`: offline changes, a reload while offline (the app opens from this device's copy, changes still waiting), back online, and another device sees them. `test/store.test.ts`: the device's guess equals the server's result for a week of offline changes. |
| 7 | ✅ | `e2e/tasks.spec.ts`: two devices rename the same task, one offline; it isn't overwritten, the device that was offline is asked, and *Keep mine* wins. `test/tasks-api.test.ts`: a different field merges silently; the same change from two devices isn't a conflict. |
| 8 | ✅ | `test/tasks-api.test.ts`: 50 tasks bulk-edited and undone in one step; Undo keeps a later change to the same field and says why. |
| 9 | ✅ | `test/tasks-api.test.ts` (server) and `e2e/tasks.spec.ts` (device): `renew pasport`, `dry claening`. `area:Home due:<7d -is:done` in `test/tasks-logic.test.ts` (a saved view stores that same text). E2E: a saved view and a rearranged navigation appear on a second device. |
| 10 | ✅ | `e2e/phone.spec.ts` at 390 px: every page without sideways scroll; the + button (58 px), 44 px check targets; capture, complete, reschedule (long press → bulk bar) and the full-screen task sheet that Back closes. |

Moved to later phases (none needed for daily use now):

- **Timer** → Phase 2, with Focus. **Notes log** (dated notes on a task or
  person) → Phase 4, with people. **Attachments** → Phase 5, with projects.
  Tasks have plain notes now.
- **Drag to reorder** within a list → Phase 5, with the Board (the rank keys
  are in place; today lists sort by time and attention).
- **Background Sync API**: not used. The outbox sends on reconnect, focus,
  open and every minute, which covers the browsers you'll use.

**Follow-ups after review (done before Phase 2):** trusted devices now default
to 90 days sliding, with a year as an option behind a fresh code (`test/auth.test.ts`);
the device copy is removed on sign-out, session expiry or revocation and when
another account signs in, unsaved changes wait for you to sign back in, and after a
restore they're held for your decision (`e2e/security.spec.ts`); storage
failures and refused changes are shown, never silent (ARCHITECTURE.md §8).
Route-level code splitting: done in Phase 2 (Routines, the routine editor,
Communications, Settings, Archive and What's new load on first use and are
precached for offline).

### Phase 2: Routines, Today and Communications

**Goal:** routines run themselves, Today tells you what matters, and replies don't get lost.

**Scope:** the recurrence engine ([recurrence.md](recurrence.md)) including
**goals, count, duration and quantity measures**, the materialiser and missed
policies, routine screens with presets, edit scopes, pauses, overrides,
groups and vacation mode · Today with routines in all lanes · the
**Communications** page · the **Overview** · the **End of day** review · Focus mode.

**Acceptance criteria**
1. Edge cases E1–E45 and the DST matrix (nine zones) pass. Property tests pass at 10,000 cases.
2. The materialiser over 10 simulated days at minute granularity, each step
   run twice, gives identical rows. A 3-day outage catches up with missed rows and no notifications.
3. S3 end to end (fake clock): *Morning messages* appears at 10:00 on Today
   and Communications with three ticks, completes when all are ticked, and is
   missed at 13:00 if not. *Evening messages* appears at 22:00. After a week,
   nothing has piled up.
4. S9: *Exercise 3×/week* shows *1 of 3* after one ＋1. *Read 30 min* fills from
   a 20-minute timer plus 10 typed minutes and completes. *8 glasses* counts up,
   corrects with −1, and reopens below target. A short week is missed with its partial progress kept.
5. Communications groups replies owed by channel. **Replied** completes the
   task and logs a note on the person. Opening a check-in lists the replies owed for its channels.
6. Must and optional: communication checks and bills land in *Must do*,
   habits and goals in *Could do*, and a manual override wins.
7. End of day: each leftover item is decided in one tap, the whole pass takes
   under 2 minutes on a 15-item fixture, and Undo reverses it.
8. Upcoming shows one line per routine by default. Overview first paint is < 1 s
   on a mid-range phone profile, and empty sections hide themselves.

**Status: approved (12/1/2026).** The recurrence engine, routines,
Today's Routines lane, Upcoming, Communications and the timer are done; your
Phase 2 brief (12/1) refined three criteria (3, 5, 6), noted in the table.
The **Overview**, **End of day** and **Focus mode** aren't built: they're
proposed as the start of Phase 3 (below).

| # | Result | Evidence |
|---|---|---|
| 1 | ✅ (E43, E44 → Phase 5) | `test/recurrence.test.ts`: E1–E3, E5–E15, E17, E21/22, E26–E31, E35, E38–E42, E45, the DST matrix in nine zones, and four properties at 10,000 cases (seed 42). `test/routines.test.ts` (server, fake clock): E4, E16, E18–E20, E23–E25, E32–E34, E36, E37. E43/E44 are recurring projects, which arrive with templates in Phase 5. |
| 2 | ✅ | `test/routines.test.ts`: 10 simulated days at minute granularity (14,400 minutes), each step run twice, with full comparisons sampled every 97 minutes and one row per slot at the end; the job claims each minute once, also with two running at once (E34). A 3-day outage catches up as missed rows, no duplicates, today normal. There are no notifications yet (Phase 3), so none can fire. |
| 3 | ✅ (refined) | Your schedule, on a fake clock (`test/routines.test.ts`) and in the browser (`e2e/routines.spec.ts`). **Refined:** Texts, WhatsApp and iMessage are each their own routine in a Messages group (each ticked on its own, each with its own history), and Today and Communications show each session as one card with a tick per platform. The morning session exists before 10:00; ticking WhatsApp completes WhatsApp only; at 13:00 the rest are *not done in their window*; the evening session appears for 22:00 and a tick at 00:30 is on time (4 AM rollover); after a week, at most one per platform is open and every one is in its history. When all three are ticked the card reads 3 of 3 and folds into *Finished today*. |
| 4 | ✅ | `test/routines.test.ts` (S9): *Exercise 3×/week* reads 1 of 3 after one +1 and is done at the third; *Reading 30 min* completes from a 20-minute timer plus 10 typed minutes (entries recorded as timer and manual); *8 glasses* counts to 9, −2 reopens it at 7; a short week is missed with its 2 kept. Progress at 2 AM Sunday night counts for that week. |
| 5 | Partly | Communications lists replies owed by channel; a check-in's sheet lists the replies owed on its channel and says ticking it won't complete them (`e2e/routines.spec.ts`: the WhatsApp reply stays owed after the WhatsApp check). Ticking a reply completes it. **Logging a note on the person** needs the notes log → Phase 4. |
| 6 | Refined | Your brief asked that routines not crowd Today, so they're in one **Routines** lane (sessions first, finished ones folded), not mixed into *Must do* / *Could do*. Each routine is *must* or *optional* (communication and bills default to must, habits and goals to optional; you can change any), shown by the yellow ring. |
| 7 | ✅ in Phase 3 | See Phase 3 below (R8). |
| 8 | ✅ (Overview in Phase 3) | Upcoming: routines that happen every day are one line at the top; each day's others fold into one line that opens (`e2e/routines.spec.ts`). Empty lanes and folds hide themselves. Overview: see Phase 3 below (R7). |

**Your testing checklist (12/1), and where each is proven**

| Asked | Where |
|---|---|
| Duplicate prevention across devices | Two devices tick the same occurrence offline: one row, done once (`test/routines.test.ts` E33, `e2e/routines.spec.ts`); racing materialisers (E34); one row per slot after 14,400 minutes |
| Offline completion, then sync | `e2e/routines.spec.ts` (ticked offline, saved on reconnect, still ticked after reload); `test/store.test.ts`: the device's guess for a day of routine ops equals the server's rows |
| Concurrent edits to definitions and occurrences | A stale change to the same routine field comes back as a conflict, other fields merge (`test/routines.test.ts`); two devices on one occurrence (E33) |
| Server downtime and recovery | E4 (3-day outage), the 10-day minute run |
| Missed occurrences across several days | E4, the week of your schedule, keep-the-latest (E24) and carry-each (E25) |
| DST and travel | The DST matrix (nine zones), spring forward in the materialiser, E16 (New York → London: today's untouched floating 10:00 moves, history stays) |
| 4 AM rollover | The 00:30 evening tick is on time; Sunday 2 AM progress counts for that week; E36 (changing the rollover leaves stored windows alone) |
| Editing or pausing with an active occurrence | E18 (removed slot cancelled, or kept as a task), E19, E20 (a one-off move survives a schedule change), E23 (pausing closes the open one as skipped; resuming brings no backlog), pause and resume in the browser |
| Before or after the window | E32 (tomorrow's done today), early and late (tonight's done at 8 AM; a missed one done later counts as done late), grace (late, not missed, within it) |
| Weekly quotas across week boundaries | The goal week ends at Monday 04:00: a short week is missed with its progress, the next opens; Sunday-night progress counts for that week |
| History preserved when definitions change | Past rows keep their version and status through a reschedule (`test/routines.test.ts`); restarting an ended routine owes nothing |
| Backup restore and reconciliation | A restore is reconciled by the next run: the gap caught up, nothing duplicated, sync sends the routines (`test/routines.test.ts`); changes made before a restore wait for your decision (`e2e/security.spec.ts`) |
| Realistic scenarios | Communications, chores (bins, plants), fitness (gym goal, reading, water), admin and payments (rent, credit card), work (weekly report), maintenance (water filter): unit, API and browser tests, and the screenshots' seeded week |

**Proposed for the start of Phase 3** (not needed to live in Ash Tasks day to
day; each depends on routines being settled first):

- **End of day**: each leftover decided in one tap, Undo for the pass.
- **Overview**: one screen across areas, with first paint under 1 s on a phone.
- **Focus mode**: one task full screen with its timer (the timer itself is built).
- From the engine: the *ask* missed policy (with recurring projects, Phase 5)
  and keeping removed slots as tasks from the editor (the op supports it).

### Phase 3: Notifications, PWA and capture from anywhere

**Scope** (the plan, plus your brief of 12/1):
- **Start of Phase 3:** the Overview, the end-of-day review, Focus mode,
  recorded time on ordinary tasks, and keeping a removed routine occurrence as
  a task (R7–R11).
- **People** (from Phase 4): the six kinds of commitment, promised and
  follow-up dates, reminders, Waiting On, no duplicates.
- **Notifications:** in-app, Web Push and Discord; timing, quiet hours,
  bundling, snooze, escalation, the morning agenda and evening review, global
  and per item settings, one grouped reminder per Messages session; retries,
  duplicates, expired subscriptions, revoked permission, restarts and outages;
  history and failed deliveries.
- **The PWA:** every page offline, the install card, the share target, and the
  iOS Shortcut through `POST /api/capture`.
- **Security:** unsaved changes after sign-out or session expiry (sealed);
  lazy pages verified offline.
- **Passkeys** were in the plan's scope but not in your brief; they're proposed
  for Phase 8 (R14, your decision).

**Acceptance criteria**
1. Rescheduling a task with 3 reminders leaves exactly 3 pending, at the new times. Completing it leaves 0.
2. Dispatcher (fake clock): quiet hours defer, stale reminders are dropped, and
   a crash mid-send retries without a visible duplicate (same tag).
3. The Web Push crypto passes the RFC 8291 test vector. A Discord message
   posts to a mock webhook with the documented format.
4. **On real devices** (recorded): a reminder arrives within 60 s on desktop
   Chrome, Android Chrome, an installed iPhone PWA and Discord. **Done** from
   an Android notification completes the task.
5. The iOS Shortcut adds a task from the share sheet. A revoked token is refused.
6. A routine with *notify when due* sends one push when its window opens, and none if done early.

**Status: approved (12/1/2026).** Criteria 1–3 and 6 pass. Criteria 4
and 5 need your devices and a deployed address. Everything they depend on is
built and tested against mock services, but they stay open (R15, R17) until
they're recorded.

| # | Result | Evidence |
|---|---|---|
| 1 | ✅ | `test/notify.test.ts`: a task with 3 reminders has exactly 3 pending; rescheduled, 3 at the new times; done, none. |
| 2 | ✅ | `test/notify.test.ts`: quiet hours (the bell at once, push at 07:00, two held arrive as one); a send cut off by a crash is retried with the same tag and Topic; after a long outage, stale reminders aren't sent. `test/day.test.ts`: the same through a whole day of real job runs. |
| 3 | ✅ | `test/notify.test.ts`: RFC 8291's worked example byte for byte; a fresh message decrypts as a browser would; the VAPID signature verifies with the public key (RFC 8292); Discord's documented format with mentions off. |
| 4 | **Open** (R15) | Needs a deployed HTTPS address (`PUBLIC_URL`) and your devices. Steps and what to record: [production.md](production.md). |
| 5 | Partly (R17) | `test/tasks-api.test.ts`: `POST /api/capture` with a capture-scoped token parses like quick add, is safe to retry, can't read anything else, and is refused once the token is revoked. The Shortcut itself on your iPhone: [production.md](production.md). |
| 6 | ✅ | `test/notify.test.ts`: your Messages session is one reminder for three platforms, shrinks as you tick them, and none if all are done early. `test/day.test.ts`: the evening session lists only the two still open. |

**Carried from Phase 2 (R7–R11), now done**

| Phase 2 criterion | Result | Evidence |
|---|---|---|
| 7 End of day | ✅ (refined) | `e2e/phase3.spec.ts`, `e2e/workday.spec.ts` (desktop and phone): decide one, several together, or leave them. Nothing moves on its own (checked on the server). You pick tomorrow's priorities, and each decision has Undo. **Refined:** Undo is per decision rather than for the whole pass. It isn't timed with a person; with bulk, 15 items take three taps. |
| 8 Overview < 1 s | ✅ | Every widget, arranged, hidden, restored, and the same on another device (`e2e/phase3.spec.ts`). First paint with 200 tasks on a phone profile slowed 4× (CPU and network), measured once: 0.46 s cold, 0.2–0.26 s warm; widgets ready in 0.8 s cold, 0.5 s warm. Not a CI gate (timings are noisy there). |
| Focus mode | ✅ | `e2e/phase3.spec.ts`: the timer survives a reload; *Interrupted* notes what came up; pause keeps the time; done moves on. `test/phase3.test.ts`: a later start wins, and a stop sent late from an offline device never ends a newer timer. |
| Recorded time | ✅ | `test/phase3.test.ts`: the timer and typed time add up, and a correction never goes below zero. Shown on rows and in the panel (`e2e/phase3.spec.ts`). |
| Keep as a task | ✅ | `test/routines.test.ts` (E18); in the editor, `e2e/routines.spec.ts` (last test): a schedule change drops today's open one, kept as an ordinary task. |

**Your Phase 3 brief (12/1), and where each is proven**

| Asked | Where |
|---|---|
| Overview widgets: rearrange, hide, restore; no clutter | `e2e/phase3.spec.ts`; empty widgets say so in one line; the layout syncs (D31) |
| End of day: accomplishments, incomplete items, reschedule/defer/delegate/cancel, individually or in bulk, routines without backlog, outstanding responses, tomorrow's priorities; quick, optional, nothing moved silently | `e2e/phase3.spec.ts`, `e2e/workday.spec.ts`; the server check that untouched items stayed put |
| Focus: one task or a sequence, timer, notes, subtasks, checklist, estimate, recorded time, quick complete, interruptions, pause/resume, timers right across devices, reloads and disconnections | `e2e/phase3.spec.ts`; `test/phase3.test.ts` (timers across devices) |
| People: for, requested, promised (with dates), owed, delegated, follow-up conversations; reminders; Waiting On; no duplicates | `test/phase3.test.ts` (one bucket per person; Waiting On order); `e2e/phase3.spec.ts`, `e2e/workday.spec.ts`; follow-up reminders in `test/day.test.ts` |
| Notifications: Discord, Web Push, in-app; timing, quiet hours, bundling, snooze, escalation, agenda, review; global and per item | `test/notify.test.ts` (13 tests); `test/day.test.ts`; settings and history in `e2e/phase3.spec.ts` |
| One grouped morning and one grouped evening comms reminder | `test/notify.test.ts`, `test/day.test.ts` |
| Retries, duplicates, expired subscriptions, revoked permissions, restarts, outages | `test/notify.test.ts`: Retry-After; 410 switches the subscription off; a crash mid-send; stale after an outage; the job twice in one minute. `test/day.test.ts`: a busy push service, an unsubscribed laptop, a 3-hour outage. Turning push off, or the browser revoking permission, removes the subscription (or the service answers 410). |
| No exactly-once claim | ARCHITECTURE.md §12, product.md §14, the settings page's wording |
| History and failed deliveries | `/notifications` (each channel's outcome and error; failures flagged), `e2e/phase3.spec.ts` |
| Unsynced changes after sign-out or expiry: not readable by another account or the signed-out screen | `e2e/security.spec.ts`: sealed, with no task text in storage or on screen. Another account's sealed changes are removed unopened; the same account's are sent on sign-in. `test/outbox-seal.test.ts`: another account's key opens nothing; a changed byte opens nothing. |
| Lazy pages offline under their caching conditions | `e2e/app.spec.ts`: after one online visit, each lazy page opens offline. Pages whose data lives on the server say they can't reach it. |
| Off-site criterion kept open | R1 |
| PGlite and Postgres; desktop and mobile; realistic full days | Unit suites on both (CI too); Playwright desktop and phone; `test/day.test.ts` and `e2e/workday.spec.ts` |

### Phase 4: People, commitments, projects and areas

Phase 3 approved 12/1. Your Phase 4 brief (12/1) asks for the people side in
full and, from Phase 5, the project and area management that doesn't depend on
templates. Phase 5 keeps templates, recurring projects, the Board and
Timeline, custom fields and the weekly review.

**Already built in Phase 3:**
- the six kinds of commitment, one bucket per person;
- promised and follow-up dates, follow-up reminders;
- the Waiting On page, derived from roles, with no duplicates.

**Scope**
- **People:**
  - person pages as the one place for everything with someone: a dated notes
    log (searchable, editable, with history);
  - their active and finished tasks; promises both ways; requests and
    hand-offs; replies owed; expected and follow-up dates;
  - important dates and birthdays; their activity;
  - optional categories (family, friends, business, contractors, service
    providers);
  - *keep in touch*.
- **Commitments ledger:** derived from tasks and their people (no separate
  records). It separates what you owe from what you're owed, and shows each as
  outstanding, overdue, renegotiated, fulfilled or cancelled, with dates and
  history.
- **Nudge:** record that you followed up, with an optional note, and set the
  next follow-up date. It sends nothing and creates no task. Waiting On points
  out what's waited unusually long, gone past its expected date, or needs
  another follow-up.
- **Important dates:** birthdays, anniversaries and other dates, as yearly
  routines on the person. Advance reminders and an optional prep task (a week
  before: *buy a gift*) go through the same recurrence engine and
  notifications.
- **Projects** (from Phase 5):
  - milestones; outcome and deadlines; sections and nesting;
  - progress that doesn't mislead: counts and milestones, and effort only
    when estimates cover the work;
  - dependencies and what's blocked; next actions;
  - *needs attention* (stalled, overdue, deadline at risk, no next action,
    blocked);
  - project history; archive and restore.
- **Areas:** a dashboard per area, and periodic area reviews.

**Acceptance criteria**
1. **S7 and S8, refined per your brief:**
   - A promise to Mom with a date shows on her page and in the ledger as
     yours to keep.
   - A hand-off to Sam with a Wednesday follow-up shows in Waiting On.
   - **Nudge** logs a note on Sam and on the task, and sets the next
     follow-up. It sends nothing and makes no task, and one Undo reverses it.
2. Delegated tasks appear in Waiting On without being marked *waiting*, exactly once.
3. The commitments ledger lists every open request and promise across people,
   oldest first, and matches each person's *I owe them*, both ways. It
   separates outstanding, overdue, renegotiated (with the dates it moved
   from), fulfilled and cancelled.
4. A 2/29 birthday produces 2/28 in 2027 and 2/29 in 2028, with its prep 7
   days before. Its reminders a week before and on the day are sent by the
   notification system (fake clock), once each.
5. Notes are dated, editable (with history and Undo) and searchable on the
   device and on the server, and they work offline.
6. Project progress is shown as counts and milestones. It's weighted by
   effort only when estimates cover the work, and never as a single
   percentage that hides that.
7. The five *needs attention* rules each fire on their fixture, and none fires
   on a healthy project (Phase 5 #4, moved here).
8. Archiving a project takes it and its tasks out of active lists; restoring
   brings them back unchanged, with their history.
9. An area with a review cadence comes due, and reviewing it resets the cadence.
10. Realistic scenarios end to end (moving in, the landlord and maintenance,
    furniture delivery and assembly, money owed, birthdays, several projects
    at once, neglected areas), with concurrent edits, offline changes,
    notification actions, history, archive and a backup restore, on both
    databases and both screen sizes.

**Status: approved (12/1/2026).** All ten criteria pass, with one
refinement (#1, Nudge as your brief defines it). With the approval you decided
R23 (drafted messages), R25 (health thresholds) and R26 (contact details), and
asked for the full commitment history (R27); all four are Phase 5 work.

| # | Result | Evidence |
|---|---|---|
| 1 | ✅ (refined) | `test/phase4.test.ts` (Nudge): a note on Sam and on the task, the next follow-up moved, no task made, nothing queued to send; one Undo reverses both. `e2e/settle-in.spec.ts` (the landlord): the promise in *You owe*, the hand-off in *owes you*, Nudge with a note and a week's wait adds a note and nothing else. **Refined:** no drafted message in their app (R23). |
| 2 | ✅ | `test/phase3.test.ts` (one bucket per person, Waiting On); `e2e/phase3.spec.ts`, `e2e/workday.spec.ts`. |
| 3 | ✅ | `test/phase4.test.ts` (the ledger): both sides from the same tasks, outstanding, overdue, renegotiated (was 12/5), kept, cancelled; oldest first; each person's page is the same ledger filtered to them; moving back to the first date clears "renegotiated". `e2e/settle-in.spec.ts` (money owed). |
| 4 | ✅ | `test/phase4.test.ts` (important dates): a 2/29 birthday through 2027 and 2028 with the real jobs on a fake clock. The prep reminder ("Buy a gift…, by Sun, Feb 28") and the day itself are each sent once (the job run twice a minute), and the occurrences are 2/28 then 2/29, the prep open from 2/21 and 2/22. A prep done early sends nothing. |
| 5 | ✅ | `test/phase4.test.ts` (notes): made once per key, edited and re-dated with history, a stale edit from another device is a conflict, delete and Undo, server search (with a typo), sync keeps the offline time. Device search in ⌘K (`e2e/settle-in.spec.ts`); notes made offline saved on reconnect, and two devices adding at once both kept. |
| 6 | ✅ | `test/phase4.test.ts` (progress): counts with milestones apart; effort shown only when estimates cover 80% of the work, and hidden when one big task has none. The pips UI in `e2e/settle-in.spec.ts` ("0 of 4 tasks done · 0 of 1 milestone"). |
| 7 | ✅ | `test/phase4.test.ts`: overdue, a late milestone, deadline at risk, stalled, and no next action (waiting, or blocked by an unfinished task) each fire on their own fixture. A healthy project fires none; on hold and archived aren't checked. |
| 8 | ✅ | `test/phase4.test.ts` (archive keeps the status and history; the project's history lists its tasks' changes). `e2e/settle-in.spec.ts`: archived, its tasks leave All tasks, restored from the Archive's Projects tab, back as they were. A backup restore keeps archived projects. |
| 9 | ✅ | `test/phase4.test.ts` (areas): due at once if never reviewed, a review resets the clock (next in 30 days), Undo. `e2e/settle-in.spec.ts`: the review lists the overdue registration; *Reviewed*. |
| 10 | ✅ | `e2e/settle-in.spec.ts`: moving in, furniture delivery and assembly, the landlord, money owed, a birthday, a neglected area, offline, two devices. Concurrent edits: `test/phase4.test.ts`. Notification interactions: birthday reminders on the fake clock. History, archive, and a backup restore that keeps notes, categories, important dates with their prep, archived projects and first due dates. Phone at 390 px: `e2e/phone.spec.ts`. Both databases, locally and in CI. |

**Your Phase 4 brief (12/1), and where each is proven**

| Asked | Where |
|---|---|
| Person profile as a central place: notes log, active and completed tasks, promises both ways, requests, delegated, responses owed, expected and follow-up dates, important dates, activity | The person page (`e2e/settle-in.spec.ts`, `e2e/phone.spec.ts`). "Replied" logs on the person (`test/phase4.test.ts`, R5). History fetches everything finished with them. |
| Notes searchable, editable, timestamped; no task needed | `test/phase4.test.ts` (notes), ⌘K and server search |
| Optional categories | The person page's category; filters on People (`e2e/settle-in.spec.ts` sets *Services*) |
| Ledger from tasks and people; owe vs owed; no duplicates; outstanding, fulfilled, cancelled, overdue, renegotiated with dates and history | `shared/tasks/commitments.ts`, `test/phase4.test.ts`, the Commitments page |
| Nudge: record, optional note, next date; no messages, no duplicate tasks; visibility of long waits, overdue, follow-ups | `test/phase4.test.ts`, Waiting On's marks, `e2e/settle-in.spec.ts` |
| Birthdays and dates: advance reminders, optional prep, through the existing recurrence and notifications | `shared/people/dates.ts` (routines and 'day' reminders), `test/phase4.test.ts` |
| Projects: milestones, deadlines and outcomes, sections, progress, dependencies, next actions, stalled and overdue, history, archive and restore; no misleading percentages | `shared/tasks/projects.ts`, `test/phase4.test.ts`, `e2e/settle-in.spec.ts` |
| Areas: dashboards, periodic reviews | The area page; `test/phase4.test.ts`, `e2e/settle-in.spec.ts` |
| Simple creation, quick capture, shortcuts, mobile, offline, history, Undo | A person, note, project or commitment takes one line. `g k` opens Commitments. Every change is an op (offline, Undo, history). Phone checks. |

### Phase 5: Projects, templates and the weekly review

Phase 4 approved 12/1. Your Phase 5 brief (12/1) sets the scope below and
replaces the earlier criteria (the original five are folded in: #1 → 4, #2 → 5,
#3 → 2 and 3, #5 → 7).

**Scope**
- **Project views:** List, Board and Timeline of the same tasks, milestones,
  sections and dependencies; a change in one is in the others at once.
  - *Board:* grouping you choose (section, status, priority, person, a
    single-select field); drag between and within groups; add a card in a
    column; select several and edit them together; filters; saved
    configurations (saved views with a layout); *Move to…* on a phone and from
    the keyboard.
  - *Timeline:* scheduled dates and deadlines, an optional start and end on a
    task, milestones, dependencies, zoom (days, weeks, months), what's overdue
    or likely to slip and why, and tasks without dates listed apart. Nothing
    gets an invented date or length.
- **Templates:** save a project as one, or start from scratch. Sections and
  subtasks, checklists, milestones, dates relative to the start or the
  deadline, dependencies, people and roles, estimates, priorities, reminders,
  optional items, custom fields, variables (`{{month}}`, your own). A preview
  before creating, where any value can be changed for this project only.
- **Recurring projects** through the routine engine (no second scheduler):
  on a schedule or after completion; missed policies including *ask* and
  `carry_cap`; each project has its own history; a template's later versions
  never rewrite projects already made.
- **Custom fields:** text, number, currency, date, checkbox, single and multi
  select, URL; in filters, sorting, the Board and rows; stored with the task
  (no separate database), hidden until you use them.
- **Weekly review:** last week's accomplishments, unfinished and overdue,
  upcoming deadlines, projects (progress, stalled), Waiting On and follow-ups,
  promises, routines and weekly goals, areas due, next week's priorities.
  Complements the end-of-day review; changes nothing unless you choose.
- **Attachments** (R3): private, authenticated, size limits, in backups.
- **From Phase 4:** contact details (R26), drafted messages (R23), health
  thresholds (R25), the full commitment history (R27).

**Acceptance criteria**
1. **The views agree.** List, Board and Timeline show the same tasks,
   milestones, sections and dependencies; a move, a date or a completion in
   one shows in the others at once, offline too.
2. **Board.** Grouped by section, status, priority, person or a single-select
   field. A drag between or within groups is one undoable step, and two devices
   moving cards at once both land. Keyboard moves are announced to screen
   readers; a phone uses *Move to…*. Add a card in a column, select several and
   change them together, filter, and save the setup as a view.
3. **Timeline.** Bars from start to end, dots for scheduled dates, flags for
   deadlines, diamonds for milestones, arrows for dependencies; days, weeks or
   months. Overdue and likely-to-slip tasks are marked with why; tasks without
   dates are listed apart and never given one. Moving a task warns about the
   tasks that wait for it and never moves them silently.
4. **Templates.** A template from a project and one from scratch create the
   same structure: sections, subtasks, checklists, milestones, a dependency
   chain, people and roles, estimates, priorities, reminders, optional items,
   custom fields and variables, with dates relative to the start or the
   deadline that are right across month ends and daylight-saving changes. The
   preview shows every date before anything is made, and a change there
   doesn't touch the template.
5. **Recurring projects.** *Monthly finances* makes exactly one project per
   month, even when the job runs twice or a device acts on it at the same time,
   with its tasks dated within the month. Each records the template version it
   came from; editing the template changes only later months. An unfinished
   month follows the routine's policy (*ask* lets you decide; nothing is
   cancelled silently). Dependencies stay inside their own project.
6. **Custom fields** of every type are checked on the device and the server,
   and work in filters (`field:Amount>100`), sorting, Board grouping, cards and
   rows. Creating a task still needs only a title.
7. **Weekly review** brings the nine parts together, skips empty steps,
   resumes on another device at the same step, changes nothing unless you
   choose (each change undoable), and fits in fifteen minutes on a realistic
   week.
8. **Attachments** up to 25 MB a file on tasks and projects: stored privately,
   opened only when signed in (no public links), in backups and restores, and
   deleted with Undo.
9. **From Phase 4:** contact details on a person; Nudge drafts a message to
   copy or open in their app and never sends it; health thresholds with your
   defaults and a project's own; *Kept and cancelled* loads the whole history
   from the server a page at a time, searchable and filterable.
10. **Realistic scenarios** end to end: setting up an apartment, building a
    recording studio, monthly finances, planning travel and recurring admin,
    with concurrent edits, offline changes, archive and a backup restore, on
    both databases, desktop and phone.

**Status: approved (12/1/2026).** All ten criteria pass, with one refinement
(#3: dragging on the Timeline is for a mouse, trackpad or keyboard; on a phone
a task's dates change in its sheet). Whether the weekly review fits in fifteen
minutes (#7) is for you to judge on a real week. With the approval you
approved the shared List, Board and Timeline, versioned templates, recurring
projects through the routine engine, custom fields, the weekly review and the
attachment storage, and decided R28 (List reordering), R32 (starter
templates) and R33 (off-site attachment retention, with safeguards); all
three are built at the start of Phase 6.

| # | Result | Evidence |
|---|---|---|
| 1 | ✅ | `e2e/studio.spec.ts` (the studio): a drag, a keyboard move and a *Move to…* on the Board, then the List and the Timeline show the same (finished, in progress, a span as a bar). `e2e/phone.spec.ts`: two cards planned for tomorrow from the Board are on the Timeline and leave *No dates yet*. Offline: `test/phase5.test.ts` (the device makes what the server makes): fields, a template made and used offline with changes, a Board move of several cards and a saved view give the same rows on the device and the server, matched by key. |
| 2 | ✅ | `shared/tasks/board.ts` groups by section, status, priority, person or a single-select field; a move is a change to the task, and its place a rank between its new neighbours (`test/phase5.test.ts`, the Board). Three cards moved are one Undo. Two devices: different cards both land; the same card sent two ways comes back as a conflict. Desktop drag, Alt+arrows (announced), *Move to…* and Undo: `e2e/studio.spec.ts`. Phone: *Move to…*, *Add a card* in a column, a long press selects two and the bar plans them for tomorrow (`e2e/phone.spec.ts`). A filter by a field saved as a view of the project (`e2e/studio.spec.ts`); a board grouped by a field made offline (`test/phase5.test.ts`). |
| 3 | ✅ (refined) | `shared/tasks/timeline.ts`, `test/phase5.test.ts` (the Timeline): only a task's own dates are placed, and one with none is left off and listed apart; why something may slip (overdue, planned after its deadline or the project's, waiting on something later or overdue); a move names what waits for it and would start too early, and asks *Move them too* or *Just this one*. Arrows join a task to what it waits for; days, weeks or months. `e2e/studio.spec.ts`: a span drawn as a bar, *No dates yet*. **Refined:** dragging on the Timeline is for a mouse, trackpad or the keyboard; on a phone a task's dates change in its sheet. |
| 4 | ✅ | `test/phase5.test.ts` (templates). **From scratch:** sections, subtasks, a checklist, a milestone, dependencies, people and roles, a currency field, reminders, an estimate and priority, an optional step left out, variables; made once however often; one Undo. **From a project** (a trip to Lisbon): the same structure again, from a new start. **Dates:** months first, so 1/31 plus a month is 2/28 (2/29 in 2028); from the deadline backwards; a 9:00 step either side of the March clock change lands at 9:00 local. **The preview** (`e2e/studio.spec.ts`): a step left out and one renamed for this project; the template stays as it was. |
| 5 | ✅ | `test/phase5.test.ts` (recurring projects): one project per month however often the job runs, and overlapping windows each get their own, once; after completion, the next comes two weeks after the last is finished, once, with its dependencies; tasks dated within the month; each project records its template version, and a template change reaches only later months; *expire* archives an unfinished month whole (restorable); *shift* makes nothing new until it's done; *ask* asks and does nothing more; *carry each* past its limit asks about the oldest. A device acting on an occurrence goes through the same insert, keyed by the occurrence, so it can't make a second. Dependencies stay inside their project (their keys derive from it). `e2e/studio.spec.ts`: *Monthly finances*, made from scratch and set to repeat, makes its project. |
| 6 | ✅ | `test/phase5.test.ts` (custom fields): each of the eight types checked on the device and the server; a value names only its field, and Undo puts back just that; two devices setting different fields both land, the same field is a conflict; removing a choice clears the values that used it, in one undoable step; filter (`field:Amount>100`), sort and group. `e2e/studio.spec.ts`: a select field made in Settings, set on a task, filtered on, a view saved. Creating still needs only a title (quick add everywhere). |
| 7 | ✅ | `test/phase5.test.ts` (the weekly review's content): a realistic week (done, slipped, due, waiting, promises, routines and a weekly goal, an area due), and empty steps skipped; your place is kept by week, so another device resumes at the same step. `e2e/studio.spec.ts`: a step on one device, the same step on the other, finished. Each change made from it is an ordinary op (undoable); the review changes nothing by itself. Fifteen minutes is yours to judge. |
| 8 | ✅ | `test/phase5.test.ts` (attachments): uploaded to a task and opened only signed in, as a download (images inline only on request, under a sandbox, never cached); the same file twice stored once; too large, empty or not yours refused; deleting undoable; a backup carries the rows and the content outlives it; files go off-site once, encrypted under names the provider can't read, and come back after a restore into a new database. `e2e/studio.spec.ts`: a file attached, removed, and back with Undo. |
| 9 | ✅ | `test/phase5.test.ts`: contact details checked and undoable; a drafted follow-up opens in Messages, WhatsApp or email, their preferred way first, and nothing is sent; health with your thresholds, a project's own and a rule turned off; *Kept and cancelled* a page at a time, newest first, by words, person, side and state. `e2e/studio.spec.ts`: a phone number on a person, the draft and its links, the whole history. |
| 10 | ✅ | **The studio** (`e2e/studio.spec.ts`), **the apartment** on a phone ("Set up the flat", `e2e/phone.spec.ts`; Phase 4's moving-in still passes), **monthly finances** (an *admin* routine making projects), **travel** (the Lisbon trip as a template), **recurring admin** (the *ask* and *carry each* policies). Concurrent edits: two devices on one Board, fields and templates. Offline: the device-and-server test. Archive: an expired month. Restore: fields, values, templates with versions, project views, recurring routines, reviews and attachments with their content (`test/phase5.test.ts`, a backup restore). Both databases; desktop and phone. |

**Your Phase 5 brief (12/1), and where each is proven**

| Asked | Where |
|---|---|
| The same tasks, milestones, sections and dependencies in List, Board and Timeline; a change in one shows in the others at once | One store, three layouts (D43). #1 |
| Board: grouping you choose, drag between and within, inline creation, bulk selection and editing, filters, saved configurations, a phone alternative to drag | #2 |
| Timeline: scheduled dates and deadlines, an optional start and end, milestones, dependencies, zoom, overdue and likely delays, undated tasks handled clearly; no invented durations or dates | #3, D44 |
| Templates from a project and from scratch: sections and nesting, checklists, milestones, relative dates and deadlines, dependencies, people and roles, estimates, priorities, reminders, optional items, custom fields; a preview whose changes don't touch the template | #4, D46, D47 |
| Recurring projects through the existing engine: scheduled and after completion, missed policies including *ask*, own history, template changes never rewriting what's made; duplicates, unfinished ones, overlapping windows, offline, versions, dependencies | #5, D48, D49 |
| Custom fields (eight types) in filters, sorting and views; ordinary creation not complicated; no separate unstructured database | #6, D45 |
| Weekly review: accomplishments, unfinished and overdue, deadlines, projects and stalled, waiting and follow-ups, promises, routines and weekly goals, areas, next week's priorities; complements the end of day; nothing changed silently | #7, D50. Calendar and suggestion steps join it in Phases 6 and 7 (R31). |
| Attachments: limits, private storage, authenticated access, backup and restore, no permanent public URLs | #8, D51 |
| Contact details (R26), drafted messages that are never sent (R23), health thresholds (R25), the whole commitment history (R27) | #9, D52–D54 |
| Progressive disclosure, visual identity, offline, conflict-safe undo, shortcuts, quick capture, mobile | Fields and spans hide behind *More*; Board and Timeline load only when opened (the main bundle stays under its limit); every change is an op (offline, Undo, history); phone checks at 390 px with 44 px targets (`e2e/phone.spec.ts`) |
| Testing: drag ordering and concurrent edits, view consistency, cycles and blocked tasks, templates, month ends and DST, recurring duplicates, unfinished occurrences, history after template changes, field validation and filtering, weekly review accuracy, offline sync, archive and restore; both databases, desktop and phone | `test/phase5.test.ts` (37 tests), `e2e/studio.spec.ts` (5), `e2e/phone.spec.ts` (the Phase 5 phone test), on PGlite and Postgres 16 |

### Phase 6: Calendar and Google

Phase 5 approved 12/1. Your Phase 6 brief (12/1) sets the scope below; it
keeps the consolidated plan's links, conflicts, capacity and ICS, and adds
time blocks on existing tasks, capacity with your own hours and buffers, and
the deferred calendar parts of Overview, Today and the reviews (R19, R20,
R31). It starts with R28, R32 and R33 from Phase 5.

**Scope**
- **Google Calendar** with the fewest permissions that work: choose which
  calendars to sync; read their events; one **Ash Tasks** calendar of its own
  for time blocks; initial and incremental sync; recurring events and their
  exceptions; all-day events; cancelled, deleted, moved and rescheduled events
  (also between calendars); time zones and clock changes; previously synced
  events offline; a clear sync status and recovery from errors. Refresh tokens
  are sealed. Nothing is written to any other calendar or event without your
  explicit opt-in.
- **Calendar views:** Day, Week, Month and Agenda, built for a phone as well as
  a desktop. External events, appointments, scheduled tasks, deadlines, time
  blocks, routines and appointment-linked prep and follow-ups each look
  different, and you choose which categories and calendars are shown.
- **Appointment-linked tasks:** a task tied to an appointment or event, timed
  relative to it, either by elapsed time ("30 minutes before", "an hour after
  it ends") or by local calendar dates and times ("two days before", "the next
  day at 9 AM"). When an appointment changes, the affected tasks are listed
  and you're offered the adjustment; nothing unrelated moves, completed and
  hand-set dates never move, and a deleted appointment follows each link's
  choice. Recurring-event exceptions and several links per appointment are
  handled.
- **Time blocks:** reserve calendar time for an existing task (no copy of the
  task); several blocks per task; move, resize or remove them; against its
  estimate and recorded time. Finishing or deleting a block doesn't finish or
  delete the task.
- **Capacity:** working hours, personal availability, buffers and protected
  time; known scheduled time (events, blocks) kept apart from estimated
  workload; tasks without an estimate counted, never given one; overloaded days
  flagged; suggestions only, applied with your approval.
- **Overview, Today, End of day and the weekly review:** upcoming appointments,
  available capacity, conflicts and preparation (R19, R31); calendar reminders
  and appointment changes through the existing notification system (R20); no
  second notification or recurrence engine.
- **ICS:** a private feed of your tasks and blocks for other calendar apps, and
  read-only subscriptions.

**Acceptance criteria**
1. **Connecting Google** asks only for the calendar list (read), events
   (read) and calendars the app creates. Tokens are sealed, never logged and
   never in backups. Disconnecting revokes access. An expired or revoked token
   shows *Reconnect Google* within one sync cycle (and a notification), and
   reconnecting resumes without duplicates.
2. **Sync** (against a fake Google in CI that follows Google's documented
   behaviour): an initial sync, then incremental ones with sync tokens; an
   expired token (410) resyncs in full and keeps every link; recurring series
   with moved, cancelled and edited instances; all-day and multi-day events;
   cancelled, deleted and rescheduled events; an event moved between calendars
   keeps its links; zones and clock changes; a re-run over unchanged data
   writes nothing; rate limits and outages are retried with backoff, and the
   status says what happened and when it'll try again.
3. **Writes** go only to the *Ash Tasks* calendar. A failed write is retried
   and shown; a change made in Google and here at once comes back as a
   conflict, never a silent overwrite.
4. **Views:** Day, Week, Month and Agenda, each category distinct and
   switchable, each calendar shown or hidden, usable at 390 px (not a shrunken
   desktop), and readable offline from the last sync.
5. **Linked tasks:** the four examples in the brief resolve correctly,
   elapsed and local, across a clock change and in another zone. When the
   appointment moves, each linked task follows its link (*move*, *ask* or
   *leave*); completed, in-progress and hand-set dates never move; a cancelled
   appointment follows *on cancel*; moving one instance of a recurring event
   changes only that instance's tasks; one appointment can have several.
6. **Time blocks:** several per task, created, moved, resized and removed here
   or in Google, never copying the task; finishing a block can record its time
   without finishing the task; deleting one leaves the task.
7. **Capacity:** each day shows its available time from your hours, buffers
   and protected time, with known scheduled time and estimated work apart and
   unestimated tasks counted; an overloaded day is flagged, with suggestions
   you approve one by one.
8. **Overview, Today, End of day and the weekly review** show appointments,
   capacity, conflicts and preparation; appointment reminders and changes
   arrive through the existing notifications, once each.
9. **Backups:** a restore never duplicates events in Google or here; calendars,
   events and links are isolated per account (the guard and scoping tests).
10. **Realistic scenarios** end to end: personal appointments, a furniture
    delivery, gym sessions, a weekly call, travel across zones and recurring
    work, with concurrent changes, offline edits, both databases, desktop and
    phone.
11. **The real-account checklist, recorded** (until then Google is labelled
    *Beta*): connect and choose calendars (counts match Google for 30 days) ·
    Google edits arrive within 2 minutes with push, 10 with polling · moving
    one recurring instance moves only its links · *ask* asks once per move ·
    time blocks round-trip (made here, moved here, moved in Google, deleted in
    Google) · revoked access shows *Reconnect* within one cycle · two hours of
    downtime catch up without duplicates · a forced 410 resyncs without losing
    links.

**Status: conditionally approved (12/1/2026).** You approved the
implementation, the calendar architecture, the tests and the integration with
tasks, recurrence, notifications and reviews, and the decisions on read-only
external calendars, links that ask by default, keeping recorded time and the
dedicated Ash Tasks calendar. The conditions, and where each stands: R37 (DNS
rebinding) fixed before production use (done, below); the weekly review's
calendar step browser-tested with a screenshot (done: `e2e/calendar.spec.ts`);
Google stays *Beta* until R34; delivery of notifications stays open until
checked in production (R38); R35 moves into Phase 7; R36 isn't built.

**Results (12/1).** Built and tested as below, on PGlite
and Postgres 16, desktop and phone, all against a stand-in for Google that
follows its documented behaviour (`test/fake-google.ts`, also served to the
browser tests by `e2e/fake-google-server.ts`). Google itself is **not yet
verified**: the app labels it *Beta* until #11 is done with your account (R34).

| # | Result | Evidence |
|---|---|---|
| 1 | ✅ (stand-in; real account: #11) | `test/google.test.ts` (connecting): exactly the three scopes, PKCE (S256), a one-time state bound to your session (a forged or reused one, or another account's session, is refused), offline access; declined or too few scopes saves nothing and hands the grant back; tokens sealed (never in the clear in the database, never sent to a device, not in backups: `test/backup.test.ts`). Revoked: *needs reauth*, one notification, nothing more tried; connecting again resumes with the same account, calendars, events and blocks, nothing twice. Disconnecting revokes, deletes the tokens, hides the calendars and keeps tied tasks. `e2e/google.spec.ts`: connect (with your code), choose a calendar, disconnect. |
| 2 | ✅ (stand-in) | `test/google.test.ts` (reading events): a first sync over several pages (timed, all-day, multi-day, a weekly series at 7:00 across the March clock change, an event in London's zone; nothing older than the window, nothing from calendars you didn't choose); a re-run writes nothing and fetches no repeats; moved, cancelled and added events, one repeat moved and one cancelled; two runs at once make each event once; an expired sync token (410) lists in full, cancels what was deleted meanwhile, keeps every row and link. Rate limits (Retry-After honoured, a 403 rate limit too) and outages back off, doubling; Settings and the Calendar say what happened and when it tries again. |
| 3 | ✅ (stand-in) | `test/google.test.ts` (time blocks): written once with a private marker, its own copy coming back changes nothing; moved and removed here, they follow; moved or deleted in Google, here too (the task never); changed in both places, a conflict either way (while listing, or If-Match at write time), settled *keep Google's* or *keep mine*; a failed write retried with backoff, a lost answer never made twice, eight failures shown as failed (*Try again*). Every write in the whole file went to the Ash Tasks calendar only. `e2e/google.spec.ts`: a block written there, moved there, moved here. |
| 4 | ✅ | `e2e/calendar.spec.ts`: Day, Week, Month and Agenda; each kind hidden and shown, and a calendar; read offline from the device's copy. `e2e/phone.spec.ts`: every view and Settings → Calendar at 390 px with no sideways scroll; the week strip, a tap on empty time, the week as a list, the month with dots, 44 px targets. `test/calendar-view.test.ts`: what each view draws, overlaps side by side. |
| 5 | ✅ | `test/calendar.test.ts`: the dentist with documents 2 days before, leave 30 min before and a follow-up the next day at 9 (one Undo); a hand-set date, done and in-progress tasks never moved; a cancelled appointment by each *on cancel*. `test/calendar-logic.test.ts`: elapsed and local offsets across the clock change and in another zone. `test/google.test.ts`: one repeat of a weekly call moved in Google moves only that repeat's task; a delivery rescheduled moves tasks set to follow, asks about the one set to ask, leaves the one you set by hand; several links on one appointment. `test/store.test.ts`: the device does the same offline. |
| 6 | ✅ | `test/calendar.test.ts`: several blocks for one task, moved, done (its time recorded once, the task still open), removed (the task and the recorded time stay). `e2e/calendar.spec.ts`: dragged across empty time, dragged to move, Alt+↓, done, removed. In Google: #3. |
| 7 | ✅ | `test/calendar-logic.test.ts`: free time from your hours, protected time and busy events with buffers; blocks known, estimates apart, unestimated counted and never sized; today counts from now; overlaps and blocks outside your hours flagged; an overloaded day's suggestions never past a deadline or a must. `e2e/calendar.spec.ts`: the day's panel; moves and open slots happen only when pressed. |
| 8 | ✅ | `e2e/calendar.spec.ts`: Today's *On your calendar*, the Overview's *This week's time* and appointments in *Coming up*, tomorrow in the end-of-day review; the weekly review's step shows when next week has something (`shared/review/weekly.ts`). `test/calendar.test.ts`: a reminder before each appointment (moved, changed lead or cancelled, it follows) and when a block starts if you ask, once each. `test/google.test.ts`, `test/ics.test.ts`: one notice per change from Google or a subscription. |
| 9 | ✅ | `test/google.test.ts`: a restore duplicates nothing here or in Google (rows keep their ids; a block made since is found again in Google, not written twice); another account's Google account, calendars, events, push channel and sign-in never reach yours. `test/calendar.test.ts`, `test/ics.test.ts`: another account can't see, tie to, move, block, refresh or remove anything of yours. `test/guard.test.ts`: every new route as a stranger. |
| 10 | ✅ | Personal appointments (the dentist), a furniture delivery (Google, desktop), gym sessions (a weekly series across the clock change), a weekly call (one repeat moved), travel across zones (London), recurring work (a weekday stand-up), a school calendar by subscription; concurrent changes (both places at once, two syncs at once), offline edits (`test/store.test.ts`), both databases, desktop and phone. |
| 11 | **Open** (R34) | Needs your Google Cloud project and account; steps in production.md §11. Until it's recorded, Google stays *Beta*. |

**Your Phase 6 brief (12/1), and where each is proven**

| Asked | Where |
|---|---|
| Google: choose calendars, read events, a dedicated Ash Tasks calendar for blocks, initial and incremental sync, repeats and exceptions, all-day, cancelled, deleted and rescheduled, zones and DST, offline, a clear status and recovery | #1–#3, D55–D56, D59 |
| The fewest permissions; credentials and refresh tokens protected; nothing else changed without your say | D55; tokens sealed and kept out of backups; writes only to the Ash Tasks calendar (#3) |
| Day, Week, Month and Agenda, each kind distinct, categories and calendars shown or hidden, made for a phone | #4 |
| Appointment-linked tasks, elapsed and local, the four examples | #5 |
| Changes: affected tasks identified and offered; nothing unrelated moved, hand-set deadlines never overwritten; deleted appointments, completed prep, repeat exceptions, several links | #5, D57, D58 |
| Time blocks: no duplicate task, several per task, moved and removed, estimate and recorded time; finishing or deleting a block leaves the task | #6, D60 |
| Capacity: hours, availability, buffers, protected time; known apart from estimated; no invented durations; suggestions only | #7, D61 |
| Overview, Today, End of day, the weekly review; reminders through the existing notifications; no second notification or recurrence engine | #8, D62, D63 |
| Testing: OAuth expiry, revocation, reconnection; incremental sync and expired tokens; duplicates; repeat exceptions; events moved between calendars; deletes and reschedules; concurrent changes; offline edits; zones and DST; relative dates; blocks; write failures; restore without duplicates; rate limits and outages; privacy and isolation; the scenarios; both databases, desktop and phone | `test/google.test.ts` (28), `test/calendar.test.ts` (8), `test/calendar-logic.test.ts` (14), `test/calendar-view.test.ts` (6), `test/ics.test.ts` (9), `test/store.test.ts` (offline), `e2e/calendar.spec.ts` (6), `e2e/google.spec.ts` (4), `e2e/phone.spec.ts` (the calendar on a phone) |
| Integrations explicitly unverified until tested for real | Google labelled *Beta* in Settings; #11 and R34 open |
| The register kept, with exports, passkeys, the Web Push review and production setup | §4 (R14, R22, R30, R1, R15, R17, R18, R29, R34–R37) |

### Phase 7: Intelligence and automation

Phase 6 conditionally approved 12/1. Your Phase 7 brief (12/1) freezes the
core feature scope: Phase 7 makes what exists more intelligent, connected and
useful, without new systems. It keeps the consolidated plan's suggestions
inbox, extraction from pasted text and shares, rescheduling suggestions and
duplicate review, and adds Insights (moved here from Phase 8), the assistant,
the daily briefing and the weekly summary, and capacity-based project risk
(R35).

**How it's built (decisions D65–D74)**
- **Deterministic first.** Priorities, scheduling, deadlines, dependencies,
  project health and risk, routine statistics, duplicates and every proactive
  suggestion are rules over your own data (`shared/intel/`), the same on the
  device and the server, each with its explanation. The app is fully usable
  with no AI provider.
- **AI only where it adds something, and only when you ask:** reading pasted
  text into proposals, and answering free-form questions. Nothing scheduled
  or automatic ever calls it, so it can't spend money unattended. Optional,
  off until configured and turned on, provider-independent behind one
  interface (Anthropic first), with a daily and monthly request limit, a
  timeout, a token cap and a fallback to the rules.
- **Untrusted content stays data.** Pasted text, calendar descriptions,
  notes and records are passed as delimited data, never instructions; the
  model can only return proposals in a strict shape (checked, malformed parts
  dropped and said so); nothing is created or changed until you approve it,
  and then only through the existing validated operations (history, Undo).
  The assistant reads through a few read-only, account-scoped functions; it
  has no database access and can't act.
- **One suggestions system** (replaces the planned automations engine: an
  outcome-based follow-up or a waiting trigger is a suggestion you accept).
  Each suggestion has a stable key and a fingerprint of the facts behind it:
  dismissed stays dismissed until those facts change materially; snoozed
  comes back on its day; accepting runs its proposed operations as yours (one
  Undo); feedback is kept. Suggestions are computed by the rules, never
  stored; only your decision is (D69). Notifications stay quiet: the morning
  agenda mentions them, and only a few urgent kinds may send one notice a day.
- **Not built (frozen scope):** email-in (inbound mail infrastructure and its
  cost), a separate automations engine, *Light day* mode, tunable attention
  weights (R39).

**Scope**
1. **Prioritization:** Today and the Overview say what deserves attention
   next and why, from deadlines, scheduled and available-from dates, priority
   and must/optional, commitments, estimates, what's left of today, what a
   task blocks or waits for, milestones, overdue work, follow-ups, appointment
   preparation and routine windows. Your own priorities and deadlines are never
   overridden by a score; the order is a set of explained rules.
2. **Scheduling assistance** on the calendar and capacity: open slots for a
   task, moving optional work off overloaded days, splitting a large estimate
   into sessions, preparing for appointments, doing first what unblocks
   others, and too little time before a deadline (and a project's, R35). Hard
   deadlines, flexible dates and optional work are marked as such; nothing is
   sized without an estimate; nothing changes without your approval.
3. **Intelligent capture:** paste a message, a conversation, an email or
   notes, and see proposed tasks, subtasks, checklists, projects, people,
   commitments both ways, waiting-ons, follow-ups, deadlines, appointments and
   possible routines, each marked stated or inferred and quoting its words;
   ambiguous dates and people flagged, never guessed; matched to your people,
   projects and open tasks (duplicates caught); edited, deselected, combined
   or rejected before anything is made; made in one batch with one Undo.
   Works with the rules alone; AI reads more when you turn it on.
4. **Proactive suggestions:** overdue commitments, no reply, a follow-up to
   schedule, stalled projects, deadlines beyond your time, unfinished
   preparation, routines often missed, neglected areas, likely duplicates, one
   task holding up several. Accept, dismiss, snooze, feedback.
5. **Insights:** completion over time, planned against done, routine
   consistency, time by project and area, estimated against recorded,
   workload against capacity, overdue load, commitments kept, waiting time,
   projects finished and stalled, tasks often moved. Each says how it's
   counted, with a table and a CSV. No scores, streak penalties or counts that
   reward trivial tasks.
6. **Assistant:** answers about your own data ("what's most important
   today", "what am I waiting on", "what did I promise this week", "which
   projects are behind", "what should I prepare for tomorrow", "how much time
   do I have this week", "what household things have I neglected"), each
   answer linked to its records. The common questions are answered by the
   rules (offline too); free-form ones use AI when it's on. Proposed changes
   are shown for approval and made through operations.
7. **Daily briefing and weekly summary:** one short screen in the morning
   (and the agenda notification) and the weekly review's summary and
   suggestions step (R31): decisions, not another routine.
8. **AI settings:** what's sent, to whom, and why, shown before the first
   request; minimum context per request (no secrets, attachment contents or
   contact details); usage so far against your limits.

**Acceptance criteria**
1. **Recommendations** on Today and the Overview each carry their reasons, and
   a property test shows a task you marked urgent, must, or due today is never
   ranked below one that isn't, all else equal; nothing about them changes data.
2. **Scheduling suggestions** never break a deadline, a dependency or a day's
   free time (property test over generated weeks), never size a task without an
   estimate, and apply only when you approve each.
3. **Capture, rules only:** an evaluation set of at least 40 realistic
   messages, emails and notes scores at least 90% precision for the proposals
   the rules make, each quoting its words; ambiguous dates and people are
   flagged; duplicates of open tasks are caught; nothing is created without
   your approval; made in one batch with one Undo, offline too.
4. **Capture and the assistant with AI** (against a stand-in provider in CI):
   a prompt-injection set produces at most harmless proposals, never an
   action; malformed, oversized, slow and failing answers fall back to the
   rules with a plain message; limits stop requests when reached; requests
   carry only the minimum context (checked byte for byte). Against the real
   provider: the evaluation set scores at least 90% precision (R40, external).
5. **Suggestions:** each detector fires on its case and not on near misses; a
   dismissed suggestion doesn't come back until its facts change; a snoozed one
   returns on its day; accepting is one validated, undoable action, offline
   too; the job is idempotent under its lock; concurrent changes and a
   restore don't duplicate or resurrect them.
6. **Insights** match hand-computed figures on a seeded history, each explains
   its calculation, and each table exports as CSV.
7. **Assistant:** the seven example questions are answered from the records
   (without AI), linked to them; a proposed change is applied only through an
   approved operation; another account's data is never reachable.
8. **Briefing and summary:** the morning agenda and the briefing agree, list at
   most three recommendations and three suggestions, and the weekly review's
   suggestions step works; notifications stay within their daily cap.
9. **Everything** keeps the visual identity, 390 px phone layouts, offline use,
   progressive disclosure, history and conflict-safe Undo; both databases,
   desktop and phone.

**Status: approved (12/2/2026).** You approved the implementation, the
decisions, the tests and the Phase 6 conditions' resolution, and in particular
the deterministic-first design, optional AI, explained recommendations,
changes only by approval, the one suggestions system and a fully working app
without an AI provider. Your decisions on what was open: AI stays
*unverified* until tested against the real provider (R40); capture samples
only when you choose them, kept on your device (R41); suggestion thresholds
unchanged until real use says otherwise (R42); Insights performance measured
in Phase 8 (R43); Google write access stays out of scope (R36). Everything
works with no AI provider. Built and tested as below, on PGlite and
Postgres 16, desktop and phone.

**Results (12/2).**

| # | Result | Evidence |
|---|---|---|
| 1 | ✅ | `test/intel.test.ts`: tiers and every reason in words (overdue, due, a promise, preparation by how close, a follow-up due, a closing routine window, what it unblocks, fit with today's open time; never a length without an estimate); nothing changed; **property test** (300 runs): a task marked urgent, must or due today is never ranked below the same task without it. `e2e/intel.spec.ts`: *Your day* with its reasons and *How this is ordered*. `test/ask.test.ts`: the same order answers "most important today". |
| 2 | ✅ | `test/intel.test.ts`: open slots after what a task waits for, when it's available, before its deadline; sessions of up to 90 minutes, one a day, saying when they don't fit; only optional work moved off an overloaded day, never past a deadline or what depends on it; deadline risk cumulative and explained, unestimated tasks named and not counted; project risk (R35); preparation before an appointment; **property test** (150 generated weeks): no slot outside open time or a day's free time, before now, after a deadline, before its availability or what it waits for, and none overlapping. Applied only by your choice: `e2e/intel.spec.ts` (*Find time*, *Block it*). |
| 3 | ✅ (rules) | `test/capture-extract.test.ts` over 69 messages, chats, emails and notes (`test/fixtures/capture-eval.ts`), every proposal quoting words that are in the text. **The rules were tuned on this set**, so their score on it only shows they still handle what was fixed; it says nothing about messages they haven't seen. What does: the two held-out batches, each scored on first sight, before any change for it, at 76.5% and 78.6% precision. Their general gaps were fixed, which makes them tuned too (R41). Ambiguous dates and people have no value until you choose; duplicates start unticked; text addressed to the app is set aside; what you keep is one batch, one Undo, on the server and on the device offline. `e2e/intel.spec.ts`: review, a two-way date settled, edited, one left out, added, undone; offline. |
| 4 | ✅ (stand-in; real provider: R40) | `test/ai.test.ts`: off until set up and turned on with consent; capture sends only the instructions, the date and the text (byte for byte); the real SDK's HTTP body checked through a stand-in API (model, fixed address, structured output, effort, fallback, nothing else); failing, slow (deadline), malformed, declined and too-long all fall back with a plain message and are counted; the daily limit stops requests without sending; an injection that "obeys" can only produce a task title you'd have to approve, and nothing changes; the ledger keeps no text. |
| 5 | ✅ | `test/intel.test.ts`: each detector on its case and not on a near miss; stable keys, fingerprints that change only with the facts; dismissed and accepted stay away, snoozed returns on its day, stale ones vanish. `test/intel-api.test.ts`: two devices dismissing at once make one row; it syncs; Undo brings it back; accepting is one batch with its action; a stranger's subject refused; a restore keeps decisions without duplicating or resurrecting; the notice once a day however often or concurrently the job runs, and not after a dismissal. Offline: decisions and proposals apply on the device first (`test/capture-extract.test.ts`, the store). `e2e/intel.spec.ts`: accepted and undone, dismissed with a reason, brought back, snoozed. |
| 6 | ✅ | `test/insights.test.ts`: on a seeded history, every figure in all ten tables matches one worked out by hand; each says how it's counted; no scores, grades or streaks; CSV quoting; the route. `e2e/intel.spec.ts`: *How it's counted* and a CSV download. |
| 7 | ✅ | `test/ask.test.ts`: the seven questions answered from the records by rules, each with its records. `test/ai.test.ts`: a free-form question reads only through lookups scoped to you (no descriptions; another account's task never seen), references and proposals kept only for records it was shown; nothing applied without approval. `e2e/intel.spec.ts`: an example question, and one the rules don't know. |
| 8 | ✅ | `test/day.test.ts`, `test/intel-api.test.ts`: the morning agenda is the briefing (at most three things to do and three suggestions), the same function as Today's; the urgent-suggestions notice once a day at most. The weekly review starts with *The week in brief* and has a *Suggestions* step (R31; `test/phase5.test.ts`). |
| 9 | ✅ | `e2e/phone.spec.ts`: Suggestions, Capture text, Ask, Insights, Settings → AI and the weekly review at 390 px with no sideways scroll, 44 px actions; screenshots. Offline capture and offline decisions; history and one Undo for every accepted proposal; both databases in CI. |

**Your Phase 7 brief (12/1), and where each is proven**

| Asked | Where |
|---|---|
| Deterministic intelligence separate from AI; fully usable without a provider; no paid requests for routine operations | D65–D67; everything in #1, #2, #3, #5–#8 runs with no provider |
| Prioritization on Today and the Overview, every recommendation explained, no opaque score over your priorities and deadlines | #1, D65 |
| Scheduling help: slots, moving optional work, sessions, preparation, unblockers, too little time before a deadline; no invented durations; hard, flexible and optional marked; nothing changed without approval | #2, D61, D70 |
| Intelligent capture: tasks, subtasks, checklists, projects, people, commitments both ways, waiting-ons, follow-ups, deadlines, appointments, routines; stated and inferred; ambiguity flagged; matches and duplicates; edit, deselect, combine, reject; untrusted text | #3, #4, D68, D75, D78 |
| Proactive suggestions with accept, dismiss, snooze and feedback; no repeats until facts change; quiet notifications | #5, #8, D69–D71 |
| Insights, explained, without misleading scores | #6, D72 |
| The assistant, grounded and linked; proposals through the validated operations; no database access, no unrestricted actions | #7, D68, D70 |
| Privacy, security and costs: what's sent shown first, minimum context, no secrets, attachments or contact details, limits, timeouts, fallbacks, no unexpected recurring cost | #4, D67, D68, D76; production.md §12 |
| Daily briefing and weekly summary, short | #8, D71 |
| Testing: recommendation accuracy, capacity, project risk, ambiguity, duplicates, conflicting commitments, dismissal and snoozing, stale suggestions, AI failures and timeouts, malformed answers, injection, unauthorized actions, sensitive data, limits, offline, concurrency, restore; both databases, desktop and phone | `test/intel.test.ts` (24), `test/intel-api.test.ts` (8), `test/capture-extract.test.ts` (9), `test/ai.test.ts` (8), `test/ask.test.ts` (8), `test/insights.test.ts` (8), `e2e/intel.spec.ts` (8), `e2e/phone.spec.ts` (Phase 7 on a phone) |
| AI not called working until checked for real | R40 open; production.md §12 has the check |

### Phase 8: Final security review and production readiness

The last planned phase (your brief, 12/2): no new major features before
launch. After it, Ash Tasks is used day to day and improved from real
experience.

**Scope**
1. **Security review of the whole application**, not just recent work:
   authentication and sessions, passkeys, TOTP, recovery codes and account
   recovery, trusted devices and revocation, CSRF, XSS, SQL injection and
   SSRF (the DNS rebinding fix reviewed again), authorization and account
   isolation, offline data, API token permissions, OAuth credential storage,
   attachments, backup encryption, secrets, rate limiting, dependencies, AI
   injection and unauthorized operations, logs and error messages, the
   private calendar feed. Findings classified by severity with evidence;
   every critical and high one resolved before release. **R22**: Web Push
   reviewed by a separate reviewer, and its output checked against
   independent implementations; never called an independent audit if it
   isn't one.
2. **Passkeys (R14)**, through an established WebAuthn library: several
   passkeys, named, with last use, each revocable; recovery codes, TOTP and
   the password stay; fresh authentication before security-sensitive changes.
3. **Data ownership (R30):** a complete export that doesn't need Ash Tasks to
   be read: machine-readable JSON, CSV for structured records, readable
   Markdown, attachments in folders, history, routines and occurrences,
   projects, templates, areas, people, notes, commitments, time, calendar
   links and blocks, custom fields and preferences; a versioned manifest with
   checksums; no credentials. Clearly not the same thing as the encrypted
   disaster-recovery backup.
4. **Backup and disaster recovery:** the whole lifecycle tested (below) and a
   recovery procedure you can follow without knowing the code. The off-site
   criterion (R1) stays open until a real backup has made the round trip.
5. **Performance** on one, five and ten years of realistic personal history
   (R43 included), measured where you'd feel it, with the conditions and
   sizes reported; slow queries, needless loading, missing indexes and heavy
   client work investigated. No optimizing for a number alone.
6. **Accessibility and usability** of every major screen on desktop and
   phone, reducing daily friction without new settings or features, in the
   existing identity.
7. **One production setup guide**, every integration rated: implemented,
   tested locally, tested against a stand-in, verified for real, ready.
   AI's costs, limits and the real-provider check; paid AI never turned on
   by itself.
8. **Production operations** without new services or recurring costs:
   health checks, error reporting, job failures, backup and sync status,
   migrations, rollback, dependency updates, and which problems need you.
9. **A full week** of real use, end to end, both databases, desktop and
   phone.
10. **The release report** with a go/no-go, blockers kept apart from future
    enhancements.

Also from Phase 7's review: **capture samples (R41)**, only ones you choose,
kept on your device, redactable, inspectable and permanently deletable, never
sent anywhere without separate consent; capture precision and recall tracked
separately, on genuinely held-out samples, with incorrect or missed
commitments counted first.

**Not built** (frozen scope): import from other apps, and import of the
export (a restore uses the backup); the old Phase 8 list's system health
*charts* (the status page reports, it doesn't chart).

**Acceptance criteria**
1. **Security:** every area above reviewed with its evidence
   (`docs/security-review.md`), by reviewers separate from the code's author
   as well as by the author; every finding classified (critical, high,
   medium, low) with evidence and its resolution; no critical or high finding
   open; `npm audit` shows nothing high or critical that production uses.
2. **Web Push (R22):** reviewed by a separate reviewer against RFC 8291,
   8188, 8292 and 8030; the app's messages decrypted and its VAPID tokens
   verified by independent implementations; findings resolved; the report
   says exactly what kind of review it was.
3. **Passkeys (R14):** register several, name them, see when each was last
   used, revoke one; sign in with one; invalid, expired, reused and
   cross-account challenges, a replayed assertion, a revoked or another
   account's credential and a wrong origin are refused; recovery codes and
   TOTP still recover the account; sensitive changes need fresh
   authentication. Browser-tested with a virtual authenticator on desktop
   and phone; real devices are a setup check.
4. **Export (R30):** every user table is exported or listed as left out with
   its reason (a test fails on a new table that's neither); the manifest's
   checksums verify, and a changed or missing file is caught; no password,
   TOTP secret, recovery code, token, refresh token, key or webhook appears;
   attachments come out byte for byte; readable without Ash Tasks.
5. **Recovery:** restore into a fresh database (with attachments, from an
   older backup, while the app is busy) deep-equals what was backed up;
   corrupt, truncated and wrong-key backups and missing attachment objects
   are refused or reported without changing anything; an interrupted backup
   or restore leaves the previous state; offline devices reconnecting after a
   restore keep their queued changes without duplicates; calendars reconcile
   without duplicate events; retention changes never delete an attachment
   still needed. `docs/recovery.md` walks through it.
6. **Performance:** on the ten-year dataset, Today, Overview, All tasks and an
   incremental sync answer at p95 under 150 ms on the server, search under 200 ms;
   Insights, export and backup measured and reported; the first screen and
   the offline start measured in the browser on a throttled phone profile;
   no query on the hot paths without a suitable index.
7. **Accessibility:** axe finds no serious or critical issue on any major
   screen, desktop and phone; keyboard-only use of the daily flows works with
   visible focus; dialogs trap and return focus; findings and fixes listed.
8. **Production guide:** every integration rated on the five levels with
   evidence; nothing external marked verified without it.
9. **Operations:** health and readiness checks; job failures, backup age,
   off-site status and sync errors visible in the app; jobs resume after a
   restart without running twice; the runbook says what needs you.
10. **The week:** a seven-day scenario on both databases and a browser week on
    desktop and phone pass, including offline periods, two devices at once,
    notifications, failing integrations and a restore.
11. **Capture samples (R41):** saved only by your choice, on the device only,
    redacted, shown and deleted for good; precision and recall reported
    separately (commitments first), for the rules and on held-out batches.

**Results (12/2).** The full report, with the go/no-go, is
[release.md](release.md): **not production-ready until three launch checks
pass** (deploy; R1/R29's off-site round trip; R15's notifications on your
devices). Built and tested on PGlite and Postgres 16, desktop and phone.

| # | Result | Evidence |
|---|---|---|
| 1 | ✅ | [security-review.md](security-review.md): 51 findings, none critical; the 3 high fixed and replayed in tests; 2 medium and 1 low mitigated, 3 info accepted, with reasons. Separate reviewers, not an independent audit. `npm audit`: 0 |
| 2 | ✅ (separate review) | `test/notify.test.ts`: RFC 8291's vector; every message decrypted by `http_ece`, every VAPID token verified by `jose` |
| 3 | ✅ (real devices: setup check) | `test/passkeys.test.ts`, `e2e/passkeys.spec.ts` (virtual authenticator, desktop and phone) |
| 4 | ✅ | `test/export.test.ts` |
| 5 | ✅ in tests; R1 open for real | `test/recovery.test.ts`, `test/google.test.ts` (a restore), `test/offsite-cleanup.test.ts`; [recovery.md](recovery.md) |
| 6 | ✅ | [performance.md](performance.md): at ten years, bootstrap 3.8 ms, incremental sync 8.2 ms, search 89.8 ms at p95 |
| 7 | ✅ | [accessibility.md](accessibility.md); `e2e/a11y.spec.ts`: no axe findings on 32 screens, desktop and phone |
| 8 | ✅ | [production.md](production.md) §14 |
| 9 | ✅ | `test/status.test.ts`, `test/jobs.test.ts` (a job interrupted by a restart runs again, once); [operations.md](operations.md) |
| 10 | ✅ server week; browser: a whole day | `test/week.test.ts` (seven days, both databases); `e2e/workday.spec.ts` (a whole day, desktop and phone) with the offline, two-device and notification specs. A seven-day browser run wasn't built |
| 11 | ✅ | `test/capture-samples.test.ts`, `test/capture-heldout.test.ts` |

## 4. Register: deferred requirements and open criteria

Everything that was moved, refined or left open, in one place, so nothing
disappears between phases. Each phase's report updates it; an item leaves only
as **Done** (with where it's proven) or **Closed** (by your decision).

| ID | Requirement | From | Now in | Status |
|---|---|---|---|---|
| R1 | Off-site backup: a real encrypted backup uploaded to your bucket, downloaded, decrypted and restored (Phase 0 #10) | Phase 0 | When you deploy | **Open**: needs your bucket (§2 #2) |
| R2 | Notes log: dated notes on a task or person | Phase 1 | Phase 4 | **Done**: notes on people, tasks and projects (`test/phase4.test.ts`, `e2e/settle-in.spec.ts`) |
| R3 | Attachments | Phase 1 | Phase 5 | **Done**: Phase 5 #8 (`test/phase5.test.ts`, `e2e/studio.spec.ts`) |
| R4 | Drag to reorder within a list (with the Board) | Phase 1 | Phase 5 | **Done** with the Board: drag within and between columns, Alt+arrows, *Move up/down* (Phase 5 #2); a project's List shows the same order. Dragging rows in the List itself is R28. |
| R5 | *Replied* logs a note on the person (Phase 2 #5) | Phase 2 | Phase 4 (with R2) | **Done**: finishing a reply logs it, in the same Undo (`test/phase4.test.ts`) |
| R6 | Recurring projects (E43, E44), the *ask* missed policy and `carry_cap` | Phase 2 | Phase 5 | **Done**: Phase 5 #5 (`test/phase5.test.ts`) |
| R7 | Overview (Phase 2 #8) | Phase 2 | Phase 3 | **Done**: `e2e/phase3.spec.ts`; first paint measured (Phase 3 table) |
| R8 | End of day review (Phase 2 #7) | Phase 2 | Phase 3 | **Done** (Undo per decision): `e2e/phase3.spec.ts`, `e2e/workday.spec.ts` |
| R9 | Focus mode | Phase 2 | Phase 3 | **Done**: `e2e/phase3.spec.ts`, `test/phase3.test.ts` |
| R10 | Recorded time shown on ordinary tasks | Phase 2 | Phase 3 | **Done**: `test/phase3.test.ts`, `e2e/phase3.spec.ts` |
| R11 | Keep a removed routine occurrence as a standalone task (from the editor) | Phase 2 | Phase 3 | **Done**: `test/routines.test.ts` E18, `e2e/routines.spec.ts` |
| R12 | Routines in *Must do* / *Could do* (Phase 2 #6), "completes when all ticked" (Phase 2 #3) | Phase 2 | — | **Closed**: refined, approved 12/1 (own lane; a tick per platform) |
| R13 | Background Sync API | Phase 1 | — | **Closed**: not needed (the outbox sends on reconnect, focus, open and every minute) |
| R14 | Passkeys (WebAuthn) as the second factor and quick sign-in; TOTP stays as the fallback | Phase 3 scope | Phase 8 #3 | **Done** (12/2): SimpleWebAuthn; several passkeys, named, last used, removable; sign in alone (user verification required) or instead of a code; adding one needs a code typed for it and is announced; refused: unknown, expired, reused and cross-account challenges, replays, a backwards counter, wrong origin or relying party, no user verification, removed passkeys (`test/passkeys.test.ts`); browser-tested with a virtual authenticator on desktop and phone (`e2e/passkeys.spec.ts`). Real devices: a setup check (production.md). |
| R15 | Real-device push: desktop Chrome, Android Chrome, the iPhone Home Screen app and Discord, within 60 s; Done from an Android notification (Phase 3 #4) | Phase 3 | When you deploy | **Open**: needs `PUBLIC_URL` over HTTPS and your devices; steps in production.md §11 |
| R16 | A daily notification cap with overflow to a digest (plan and product.md §14) | Phase 3 scope | Later, if real use calls for it | **Deferred (your decision 12/1):** no hard cap now; volume controls stay a possible enhancement based on real use. |
| R17 | The iOS Shortcut on your iPhone (Phase 3 #5) | Phase 3 | When you deploy | **Open**: the API and revocation are tested; the Shortcut steps are in production.md |
| R18 | Discord's real-world check: a message reaches your channel, and a deleted webhook is reported | Phase 3 | When you deploy | **Open**: needs your webhook (§2 #5) |
| R19 | Appointments in the Overview, and the week's load against capacity | Phase 3 (Overview brief) | Phase 6 | **Done**: *Coming up* lists your appointments, *This week's time* each day's load against your free time; Today and the end of the day too (Phase 6 #8) |
| R20 | Calendar-change and suggestion notifications | Phase 3 scope | Phases 6 and 7 | **Done**: calendar changes (Phase 6 #8); suggestions: the morning agenda is the daily briefing (top three), and urgent ones send at most one notice a day, in the app only by default (Phase 7 #8; `test/intel-api.test.ts`, `test/day.test.ts`). Delivery on real devices is R38. |
| R21 | Notes log entries for *Nudge* and *Followed up* (with R2) | Phase 3 | Phase 4 | **Done**: Nudge logs on the person and the task |
| R22 | An independent review of the whole Web Push implementation, beyond the RFC 8291 vector (your request 12/1) | Phase 3 | Phase 8 #2 | **Done, as a separate review** (12/2): a separate reviewer (an agent session given the code, not the author's conclusions) checked it against RFC 8291, 8188, 8292 and 8030 and found 11 issues, all fixed; CI now decrypts every message with `http_ece` and verifies VAPID with `jose` (`test/notify.test.ts`). **Not** a third-party human audit: none has been done (docs/security-review.md). |
| R23 | *Nudge* opening their app with a drafted message (the plan's S8). Your brief defines Nudge as recording the follow-up, sending nothing; a deep link would need their phone number or address kept here | Phase 4 scope | Phase 5 | **Done** (approved 12/1): Phase 5 #9. Nothing is sent; a link only opens your app. Opening Messages or WhatsApp on your phone is a real-device check (with R15). |
| R24 | Templates, recurring projects (with R6), Board and Timeline, custom fields, the weekly review | Phase 5 | Phase 5 | **Done**: Phase 5 #1–7 |
| R25 | A project's stall threshold per project (`stall_after_days`) and capacity-based "deadline at risk" (fixed at 14 days and "a week, more than half open" for now) | Phase 4 | Phase 5 | **Done** (approved 12/1): your defaults in Settings → Projects, a project's own in its settings (Phase 5 #9). Capacity-based risk waits for the calendar (R19). |
| R26 | Contact details on a person (phones, emails), needed only for R23 | Phase 4 | With R23 | **Done** (approved 12/1): phones, emails, links and handles, with a preferred way (Phase 5 #9) |
| R27 | *Kept and cancelled* with the whole history: server pages, search and filters (the device keeps two weeks) | Phase 4 | Phase 5 | **Done**: Phase 5 #9; offline it shows the two weeks the device keeps, and says so |
| R28 | Dragging rows in a project's List (only the Board is dragged; the List shows the Board's order) | Phase 5 | Phase 6 (start) | **Done** (approved 12/1): drag a row within or between sections, Alt+↑/↓ from the keyboard (announced), a Move button on a phone and Move up/down in the row menu; the same rule as the Board (`planMove`), so the Board and views sorted by hand keep the same order; one Undo. `test/phase5.test.ts` (the List moves rows with the Board’s rules), `e2e/studio.spec.ts`, `e2e/phone.spec.ts` |
| R29 | Attachment files' off-site round trip on your real bucket: uploaded, listed under their keyed names, fetched back after a restore into a new database (tested against a fake S3 in CI) | Phase 5 | When you deploy, with R1 | **Open**: needs your bucket (§2 #2) |
| R30 | A downloaded backup file holds the attachment rows, not the files (they come back from the database or the bucket); a full export with files is Phase 8's export | Phase 5 | Phase 8 #4 | **Done** (12/2): Settings → Export your data (`test/export.test.ts`); the backup file still holds rows only, by design |
| R31 | The weekly review's calendar step (next week's appointments) and suggestions step | Phase 5 brief | Phases 6 and 7 | **Done**: calendar step (Phase 6 #8); *The week in brief* first and a *Suggestions* step (Phase 7 #8; `test/phase5.test.ts`, `e2e/phone.spec.ts`) |
| R32 | Starter templates (moving, a trip, monthly finances) offered when you have none | Phase 5 | Phase 6 (start) | **Done** (approved 12/1): eight starters (moving home, a room or studio, a trip, monthly finances, annual admin, home maintenance, an event, a general project) in `shared/templates/starters.ts`, with no people or fields; looked at on their own page and copied into your templates only when you choose *Add to my templates*; no project is made. `test/starters.test.ts` (each plans cleanly from a month end and across a clock change), `e2e/studio.spec.ts` |
| R33 | Off-site attachment files are never deleted from the bucket: a file you remove (and its local content, once no kept snapshot needs it) stays there, encrypted under a name that gives nothing away. Proposed: delete the off-site copy once no off-site snapshot could need it, which needs the app to know your bucket's snapshot retention | Phase 5 | Phase 6 (start) | **Done** (approved 12/1): Ash Tasks keeps off-site snapshots for `BACKUP_OFFSITE_RETENTION_DAYS` (90) and deletes a file only when no attachment (trash included), kept snapshot here or in the bucket (read back, not assumed), recent upload or backup or restore in progress needs it, and only after 7 more days; otherwise it keeps everything and records why. Dry run, audit (`offsite_cleanup_runs`), retries; Settings → Backups shows the policy, the last run and a preview. `test/offsite-cleanup.test.ts` (shared content, trash, local and off-site snapshots, retention changes, failed deletions, a backup or restore in progress or begun mid-run, unreadable snapshots, a failed listing). The real bucket run is R29. |
| R34 | Google Calendar's real-account checklist (Phase 6 #11): counts match for 30 days, edits arrive within 2 minutes with push and 10 with polling, one repeat moved moves only its links, *ask* asks once per move, blocks round-trip, revoked access shows *Reconnect* within one cycle, two hours of downtime catch up without duplicates, a forced 410 keeps every link | Phase 6 | When you deploy | **Open**: needs your Google Cloud OAuth client (production.md), `PUBLIC_URL` over https for push, and your account. Google is labelled *Beta* until it's recorded (your decision 12/1). |
| R35 | A project's "deadline at risk" from capacity (R25's fixed rule stays meanwhile) | Phase 4 (R25) | Phase 7 | **Done**: `projectRisks()` counts a project's open estimates (tasks without a deadline at the project's) with everything else due by then against your free time until its deadline, says what it counted and what it couldn't, and shows on the Overview, Ask and as a suggestion (`test/intel.test.ts`, `test/ask.test.ts`). R25's rule stays alongside. |
| R36 | Changing your real Google appointments from here (the `calendar.events` scope) | Phase 6 brief ("without explicit authorization") | Not planned | **Not now (your decisions 12/1 and 12/2)** (D55): Ash Tasks only reads them; broader write access stays out of scope |
| R37 | Calendar subscriptions: pin the checked address for the connection (DNS rebinding) | Phase 6 | Before production (your decision 12/1) | **Done**: `server/net/safe-fetch.ts` resolves once per hop, refuses any non-public answer (private, reserved, documentation and IPv6 forms that carry them, including hex-mapped `::ffff:7f00:1`, which the earlier check missed), connects to exactly the checked address while TLS verifies the host's name, checks each redirect the same way (three at most), and limits size (5 MB) and time (20 s). `test/safe-fetch.test.ts`: a DNS server that changes its answer, a rebinding through a redirect, mixed answers, disguised addresses, redirect tricks, oversize and stalled answers, and a real TLS socket (pinned address used, a later DNS answer ignored, the wrong name refused). Addresses that need a sign-in aren't supported. |
| R38 | Notifications actually delivered in production (bell, push, Discord): calendar reminders, appointment-change notices, and from Phase 7 suggestions and the daily briefing | Phase 6 | When you deploy (with R15) | **Open (your decision 12/1)**: planned and de-duplicated in tests; delivery is checked only on the real service and devices |
| R39 | Email-in capture, a separate automations engine, *Light day* mode, tunable attention weights (the original Phase 7 list) | Plan (Phase 7) | Not built (scope frozen, your brief 12/1) | **Not built** (D73): email-in needs inbound mail and its cost; automations are suggestions you accept (D69); the rest wait for real use |
| R40 | AI capture and the assistant against the real provider: the evaluation set at ≥ 90% precision, the injection set harmless, costs within your limits | Phase 7 | When you add a key | **Open; AI stays *unverified* until it's done (your decision 12/2)**: CI uses a stand-in provider (and checks the real SDK's request through a stand-in API); `npm run eval:capture -- --yes` runs the evaluation against the real one (production.md §12). |
| R41 | Capture by rules on text it hasn't seen: the two held-out batches scored 76.5% and 78.6% precision on first sight. The tuned set's score isn't representative of unseen messages | Phase 7 | Phase 8, then real use | **Your decision 12/2:** samples only when you explicitly choose one, kept on your device only, never collected automatically; you can redact, inspect and permanently delete them; sending one anywhere needs separate consent. Precision and recall tracked separately, on genuinely held-out samples, incorrect or missed commitments first. Phase 8 #11. **Built (Phase 8), and stays open for real use:** Capture → *Keep as a test sample* keeps a message (which you can redact first: emails, phone numbers and links hidden at a press, or edit it) with what you kept from it, on this device only (never sent, synced, backed up or exported; removed when you sign out); each one can be read and deleted for good, or all at once. *Check the rules on them* scores them on the device. Precision and recall are reported apart, commitments first, then each kind (`test/fixtures/capture-score.ts`, the eval script, and the samples panel). A new held-out batch (`test/fixtures/capture-heldout-3.ts`, 30 messages) was written and scored on first sight, not tuned on: **commitments 72.7% precision (8/11), 50% recall (8/16); everything 70.4% precision (19/27), 61.3% recall (19/31)**, against the tuned set's 100%. The misses are mostly commitments said casually ("I'll send a card", "call me back", "please pay it today", "I asked Sam to…"). Its numbers are pinned in a test; the next improvements should come from your own samples, then a fresh batch. No AI ever sees your samples: sending them anywhere would need a separate consent, which isn't built |
| R42 | Suggestion volume and usefulness in real use: the detectors' thresholds (three days to a follow-up, two weeks to neglected, 0.75 title similarity, 90-minute sessions) are first guesses | Phase 7 | Real use | **Kept as they are (your decision 12/2)**: improved from actual use, not speculative tuning; feedback (useful, not useful, wrong, handled) is stored per suggestion for that |
| R43 | Insights at scale: computed per request from your history; fine at today's size, unmeasured on a large history | Phase 7 | Phase 8 #6 (your decision 12/2) | **Done:** measured on one, five and ten years ([performance.md](performance.md)): 52 weeks 880 → 178 ms (p95 233 ms) at ten years after the fix; 8 weeks 71 / 93 ms |
| R44 | Recorded moments between midnight and your day's rollover (4 AM) were dated by the calendar in some counts, so they could land a day off: a project's quiet days, an area's last review, Waiting On's day count, Insights' per-day and per-week counts, the weekly summary, done and last-used dates, the notification history | Phase 8 (found by the e2e run at 1 AM) | Before deployment (your decision 12/2) | **Done** (12/2): every place a recorded moment is compared with today takes your logical day with your rollover (`logicalDate`); `projectFlags`, `areaReviewDue`, `waitSignals` and Insights now require the rollover, so a caller can't leave it out. Calendar dates stay where they're right: appointments, routine windows, scheduled and due dates, export and backup dates. `test/logicalday.test.ts`: activity between midnight and the rollover, other rollovers (00:00, 01:00, 02:00, 06:00, and 02:30 on the night it's skipped), New York, Kolkata, Auckland and London, both daylight-saving changes; its cases fail on the old code |

## 5. What's verified where

| Kind | Where | Examples |
|---|---|---|
| Pure rules | `npm test` (unit) | recurrence, parser, lanes, attention, TOTP, zones, crypto, SigV4, retention |
| Database behaviour | `npm test` on PGlite, and again on Postgres 16 in CI | migrations, constraints, auth flows, undo, jobs, backup round trips |
| Concurrency | Postgres 16 only | one job run per period across processes, dependency-cycle race |
| User flows | Playwright (phone and desktop) | the scenarios in product.md §2 |
| Model quality | `npm test` (rules, the 69-message set) and `npm run eval:capture -- --yes` (needs a key, by hand) | capture precision and recall, rules and AI side by side |
| Real external systems | manual, recorded in the PR | Google, push on real devices, Discord, R2, Railway deploy |
