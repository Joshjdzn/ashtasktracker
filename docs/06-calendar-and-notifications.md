# 6 · Calendar synchronisation and notifications

> **Status of external integrations:** nothing in this document is built or
> tested yet. Google Calendar works only once the Phase 6 acceptance checklist
> (§6.9) has passed against a real Google account. Until then, the app labels
> it *Not connected* or *Beta*, never *Synced*.

## 6.1 Principles

1. **Events and tasks are separate entities.** An appointment is never a task.
   Tasks *link* to events with a relation and an offset (`task_event_links`).
2. **Each side has one source of truth.** Google owns events. This app owns
   tasks. Time blocks are the only thing written in both directions, and they
   live in a calendar this app owns.
3. **Least privilege, asked for incrementally.** Reading comes first. Writing
   is a separate, explicit grant.
4. **Visible health.** The sidebar chip and Settings → Integrations show the
   last successful sync, the last error and what's being retried. A broken
   integration is a notification (category *system*), not a silent gap.
5. **Changes that move your plan are suggestions by default.** Event moves
   propagate to linked tasks only automatically if you set that link to *auto*.

## 6.2 Components

```mermaid
flowchart LR
  subgraph Google
    GC[(Calendar API)]
    GW[Push channel]
  end
  GW -- "change ping" --> HK[/hooks/google/calendar/]
  HK --> Q[sync request per calendar - debounced]
  CRON[poll every 10 min + nightly full window] --> Q
  Q --> SY[sync worker]
  SY <-- "events.list (syncToken / updatedMin)" --> GC
  SY --> EV[(events mirror)]
  EV -- "start/end/status changed" --> CH[(event_changes)]
  CH --> LP[link propagator]
  LP -- auto --> TK[(tasks)]
  LP -- ask --> SG[(suggestions)]
  TK -- "block created/moved" --> BW[block writer]
  BW -- "insert/patch with If-Match etag" --> GC
  TK --> RM[reminder scheduler] --> NT[(notifications)]
  NT --> DS[dispatcher] --> P[Web Push] & B[Bell] & E[Email / Discord, optional]
```

## 6.3 Google Calendar: authorisation

- **OAuth 2.0 web-server flow**, adapted from Specular's YouTube Analytics
  sign-in (`network/analytics.ts`: `access_type=offline`,
  `prompt=consent select_account`, `include_granted_scopes=true`, a signed
  `state`). The refresh token is **sealed** with the app secret (the Specular
  `seal()` pattern) and never sent to a page.
- **Scopes, requested in two steps:**

| Step | Scope (to confirm against Google's current list during the Phase 6 spike) | Grants |
|---|---|---|
| Connect (read) | `calendar.calendarlist.readonly`, `calendar.events.readonly` | List calendars, read events |
| Turn on *time blocks in Google* | `calendar.app.created` | Create **one dedicated calendar** ("ash/tasks blocks") and manage events in it, and nothing else |
| Optional: *let me move real appointments from here* | `calendar.events` | Edit events on your other calendars (off by default) |

- **Token lifecycle:** access tokens refresh about 5 min before expiry. An
  `invalid_grant` answer (revoked, password changed, or expired) sets the
  account to `needs_reauth`, stops sync, and shows a banner and a *system*
  notification with **Reconnect**.

> **Constraint (see 07 §7.3):** an OAuth app in Google's **"Testing"**
> publishing status issues refresh tokens that **expire after 7 days**. For a
> personal app that must stay connected, the consent screen has to be set to
> **"In production"**. Unverified is fine for a few users, with Google's
> *"unverified app"* warning on sign-in.

## 6.4 Reading: the sync algorithm

Per calendar, with a lock per calendar (`pg_try_advisory_lock(hash('cal:'||id))`)
so a push ping and the poll never sync the same calendar at once.

**Plan A: incremental sync with sync tokens** (the approach Google recommends)

1. **Full sync:** `events.list(singleEvents=true, showDeleted=true)`, paged.
   Upsert every event into `events`. Keep `nextSyncToken`.
   `singleEvents=true` expands recurring series into instances, each with
   `recurringEventId` and `originalStartTime`. Links attach to a specific
   instance ("prep for *this* Thursday's dentist").
2. **Incremental:** `events.list(syncToken=…)`, paged. Apply upserts and
   cancellations, then store the new token.
3. **`410 Gone`** (token invalid): drop the token and do a full sync again.
   Links survive, because they reference local event rows matched by `(calendar, external id)`.
4. **Local horizon:** keep rows from now − 90 days to now + 400 days and drop
   older ones (except linked ones), so the mirror stays small.

**Plan B: windowed polling** (fallback if the spike shows Plan A unsuitable,
e.g. how `singleEvents=true` expands endless series without a `timeMax`)

- Every 10 minutes: `events.list(updatedMin = last poll − 5 min, singleEvents=true, showDeleted=true)`.
- Nightly: a full refresh of the window `[now − 30 d, now + 180 d]`, which
  also reconciles anything missed.

> **Open item for the Phase 6 spike:** confirm against the live API how
> `singleEvents=true` behaves with sync tokens and endless series, whether an
> initial full sync bounded by `timeMin` still returns a usable
> `nextSyncToken`, and current channel expiry limits. Plan A or B is chosen
> from what the API actually does, and the result is recorded in ARCHITECTURE.md.

**Push notifications:** `events.watch` on each synced calendar opens a channel
whose token is a random secret (stored hashed). Google pings
`POST /hooks/google/calendar`. That route is public by necessity, with the
reason written beside it as the ecosystem rule requires. The route checks
`X-Goog-Channel-ID` + `X-Goog-Channel-Token`, answers 200 immediately, and
queues a debounced sync (≥ 5 s apart per calendar). A daily job renews
channels before they expire. Without a public HTTPS URL (e.g. local
development), push is skipped and polling carries it.

**Quotas and failures:** exponential backoff with jitter on 403
(`rateLimitExceeded`), 429 and 5xx. Every call has a timeout. Each sync run
writes `job_runs` with counts (upserted, cancelled, pages) and errors.

## 6.5 Change detection and relative tasks

When an upsert changes an event's `start_at`, `end_at`, all-day dates or
`status`, the sync inserts an `event_changes` row in the same transaction.
The **link propagator** (runs after each sync, and every minute) processes
unprocessed changes exactly once:

| Link `follow_rule` | Event moved | Event cancelled |
|---|---|---|
| **auto** | New target = new anchor (start or end) + `offset_min`. Update the task's scheduled time and/or deadline (`moves`), and log it (actor `sync`). Notify: *"Moved 'Bring insurance card' to Thu 8 PM because Dentist moved."* Undo is available. | Suggestion: *"Dentist was cancelled. Cancel 'Bring insurance card' too?"* |
| **ask** *(default)* | Suggestion (`origin='calendar'`, `kind='reschedule'`, `dedupe_key='evmove:<change>:<task>'`), with the proposed new time shown | Same suggestion as above |
| **never** | The task shows *"linked event moved"*, and that's all | The task shows *"linked event cancelled"* |

It never moves a task that is **completed**, **in progress**, or that you
**edited by hand after linking** (a later manual reschedule pins it, so you
aren't overridden).

**Deleted and recreated events** (a new id): a heuristic match on title
similarity ≥ 0.7, the same calendar and a start within ±14 days produces a
*"Looks like Dentist moved to Fri 3 PM — relink?"* suggestion. It never relinks silently.

**Creating linked tasks** happens from an event (Calendar or Upcoming): **＋
Prep** / **＋ Follow-up** with quick offsets (*1 h before*, *the evening
before at 8 PM*, *1 day after*). Templates can bundle several (e.g. *Doctor
visit*: bring insurance card −12 h, prepare questions −1 d, book follow-up +1 d).

## 6.6 Writing: time blocks

A **time block** is a task with `scheduled_time` and `duration_min`. With
*time blocks in Google* on:

- **Create:** insert an event into the dedicated calendar, titled with the
  task title. `extendedProperties.private.ashTaskId = <id>`, the description
  links back, and `transparency` is opaque (it shows you as busy). Store the
  returned id and etag (`events.source_task_id`).
- **Move or resize in the app:** `PATCH` with `If-Match: <etag>`.
  - `412 Precondition Failed` (changed in Google since): fetch it. If its time
    differs, **Google's edit wins for time** (you dragged it on your phone):
    update the task and tell you. Title edits in Google are ignored (the task
    owns its title).
- **Move in Google:** sync sees a changed event with `ashTaskId` and updates
  the task's schedule (actor `sync`, with undo).
- **Delete in Google:** the task is *unscheduled* (back to a plain task), with
  a notification and undo. It is never deleted.
- **Complete in the app:** the event title gets a "✓ " prefix (or the event is
  removed; a setting).
- **Echo suppression:** sync ignores changes whose etag matches the one this
  app just wrote.

## 6.7 Conflicts and workload

Computed on read (cheap at personal scale), never blocking:

- **Busy time** = events on calendars marked *counts as busy*, not cancelled,
  `transparency = opaque` + time blocks + timed routine occurrences whose
  routine has *blocks time* switched on.
- **Conflicts shown:** a block overlapping busy time (coral outline, *"overlaps
  Dentist 2–3 PM"*), a block outside working hours, two blocks overlapping,
  and a day over capacity.
- **Capacity per day** = working hours (per weekday, Settings) − busy time
  inside them. **Load** = Σ estimates of tasks scheduled that day + routine
  occurrences + blocks. Unestimated items use the context default (as
  Specular's per-category defaults do).
- Shown as Specular's *week ahead* bars (load against capacity) on Today,
  Upcoming, the Overview and Calendar's month heat tint.

## 6.8 Other calendars (no Google needed)

- **ICS export feed:** `/calendar.ics?key=…` with a per-feed key (Specular's
  pattern; rotating it retires old links). Includes timed tasks and blocks,
  deadlines as all-day events with an alarm, and optionally routine
  occurrences. Apple Calendar, Google and Outlook can subscribe read-only.
- **ICS import subscriptions:** a URL (school, sports or holiday calendars) is
  fetched every 30 min, parsed (VEVENT + RRULE via `recurrence/rrule.ts`),
  expanded within the horizon, and stored as read-only `events`.
- **Local events:** appointments created in the app (`calendars.source='local'`) when Google isn't connected.

## 6.9 Calendar acceptance (Phase 6): what "works" means

All against a real Google account, recorded in the PR with the result:

1. Connect, list calendars, choose two; the first full sync completes; event counts match Google's UI for the next 30 days.
2. Create, move and cancel an event in Google: each appears in the app within **2 min with push**, or 10 min by polling.
3. A recurring series: moving one instance changes only that instance and its links.
4. A prep link set to *ask* produces exactly one suggestion per move, and accepting it moves the task.
5. Time block: create, move in the app, move in Google, delete in Google. Each ends in the documented state.
6. Revoke access at myaccount.google.com: the app shows *needs reauth* within one sync cycle and stops calling the API. Reconnect resumes it.
7. Kill the server for 2 h and restart: sync catches up with no duplicates.
8. Force a `410` (by corrupting the stored token): a full resync happens with no lost links.

Unit and integration tests run against a **fake Google** (an in-memory server
implementing `events.list` paging, sync tokens, 410, etags/412, watch pings)
so CI needs no credentials. The checklist above is the only part that needs the real API.

---

## 6.10 Notifications

### 6.10.1 Producers

| Category | Source | Default |
|---|---|---|
| `reminders` | `reminders` rows (absolute, or relative to scheduled time, deadline, window or a linked event) | push + bell |
| `routines` | Routine window opens, for routines with *notify when due* on | push + bell |
| `deadlines` | Default deadline reminders (e.g. 1 day and 2 h before, from settings) | push + bell |
| `waiting` | `next_follow_up_at` reached; *keep in touch* cadence | push + bell |
| `calendar` | An auto-moved task, a cancelled linked event, a suggestion created | bell (push optional) |
| `suggestions` | New AI or rule suggestions | daily digest |
| `system` | Sync failing, needs reauth, backup failed, push subscription expired | push + bell (critical items ignore quiet hours) |

### 6.10.2 Scheduling: an outbox, recomputed on change

`notifications` is the outbox. **Whenever a task, occurrence or reminder
changes**, `computeNotifications(subject)` produces the full intended set,
each with a deterministic `dedupe_key` (e.g. `rem:<reminder>:<task>:<target
instant>`). Then, in the same transaction as the change:

1. Cancel `pending` rows for that subject whose key isn't in the new set.
2. Upsert the new set: `ON CONFLICT (dedupe_key) DO UPDATE SET fire_at = …, state = 'pending' WHERE notifications.state IN ('pending','canceled')`.

Completing, skipping or deleting the subject cancels everything pending for it.
Rescheduling never leaves a stale reminder behind, and re-saving never creates a duplicate.

### 6.10.3 Dispatch: at-least-once, shown once

A job runs every minute (`pg_try_advisory_lock('dispatch')`):

1. **Claim** due rows: `SELECT … WHERE state='pending' AND fire_at <= now()
   ORDER BY fire_at LIMIT 50 FOR UPDATE SKIP LOCKED`. Then set
   `attempts = attempts + 1, fire_at = now() + 2 min` (a lease) and commit.
2. For each row, in order:
   - Past `stale_after` (default fire time + 2 h) → `stale`, not sent (02 NOT-4). Critical rows have no `stale_after`.
   - Category off → `canceled`. Category in digest mode, or past the daily cap → `held`.
   - Inside quiet hours and not critical → `fire_at` = end of quiet hours (stays pending).
   - Otherwise send on each channel, then set `sent` and `sent_at`.
3. A failure leaves the row pending; the lease expires and it's retried with
   backoff up to 5 attempts, then marked `failed` (and logged).

If the process dies after sending but before marking `sent`, the retry sends
again. Every push carries `tag = dedupe_key` (and the `Topic` header), so the
device **replaces** rather than duplicates. Delivery is at least once, but you
see it once.

### 6.10.4 Channels

| Channel | Implementation | Notes |
|---|---|---|
| **Bell** | `notifications` rows with `state='sent'`; badge = unread | Always on |
| **Web Push** | Ported from Ash Health's `webpush.ts`: RFC 8291 encryption + RFC 8292 VAPID, no third-party library. VAPID keys are generated on first start and sealed in `app_settings`. | Needs HTTPS. On iPhone and iPad it works only for the **installed** PWA (iOS 16.4+). `404`/`410` from the push service disables that subscription. |
| **Email** (optional) | An SMTP or provider API (e.g. Resend or Postmark), credentials sealed | Digest only by default |
| **Discord webhook** (optional) | A webhook URL, sealed | Familiar from the Specular workflow. Off by default. |

**Actions on a notification** (Chrome and Android support them; iOS doesn't):
**Done** and **Snooze 1 h**. The service worker POSTs to
`/api/notification-action` with a **signed, single-use action token** from the
payload (bound to the notification id and expiring with it). On platforms
without actions, tapping opens the item.

### 6.10.5 Preferences (Settings → Notifications)

As in Ash Health: per category **on / daily digest / weekly digest / off**,
with channels per category, quiet hours (default 22:30–07:30, but routine
windows you've asked to be told about can be allowed through), a daily cap
(excess goes to the digest), and **Send a test**. A device list shows each
push subscription with its last success and a remove button.

### 6.10.6 Notification tests

- `computeNotifications` is pure and table-tested for every anchor, offset, DST
  and quiet-hours case.
- The dispatcher runs against Postgres with a fake clock and a fake push
  transport: claim, lease, retry, stale, held, quiet-hours deferral and the
  cap, each run twice to prove idempotency.
- Web Push crypto is tested against the RFC 8291 worked example (test vector).
- Manual checklist for Phase 3: a push arrives on desktop Chrome, Android
  Chrome and an installed iOS PWA. **Done** from a notification completes the task.
