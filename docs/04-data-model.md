# 4 · Data model and entity relationships

The complete draft schema is **[`schema-draft.sql`](schema-draft.sql)**:
45 tables on Postgres 16, with `pg_trgm` as the only extension. It was applied
to a real Postgres 16 and exercised by **[`schema-checks.sql`](schema-checks.sql)**
(31 checks, all passing, listed in §4.9), including a two-session race on
dependency cycles. When building starts, the file is split into numbered,
additive migrations by phase (§4.10).

## 4.1 Entity relationships

```mermaid
erDiagram
  AREAS ||--o{ PROJECTS : contains
  AREAS ||--o{ TASKS : "loose tasks"
  AREAS ||--o{ ROUTINES : ""
  PROJECTS ||--o{ PROJECT_SECTIONS : has
  PROJECTS ||--o{ TASKS : has
  PROJECT_SECTIONS ||--o{ TASKS : groups
  TASKS ||--o{ TASKS : "subtasks (parent_id)"
  TASKS ||--o{ CHECKLIST_ITEMS : has
  TASKS ||--o{ TASK_DEPENDENCIES : "waits for"
  TASKS ||--o{ TASK_PEOPLE : ""
  PEOPLE ||--o{ TASK_PEOPLE : "requester · responsible · involved · waiting_on"
  TASKS ||--o{ TASK_TAGS : ""
  TAGS ||--o{ TASK_TAGS : ""
  TASKS ||--o{ NOTES : "notes log"
  PEOPLE ||--o{ NOTES : "history"
  TASKS ||--o{ ATTACHMENTS : ""
  ATTACHMENTS }o--|| BLOBS : "file bytes"
  TASKS ||--o{ REMINDERS : ""
  TASKS ||--o{ TIME_ENTRIES : ""
  TASKS }o--o| LOCATIONS : at
  ROUTINE_GROUPS ||--o{ ROUTINES : groups
  ROUTINES ||--|{ ROUTINE_RULES : "versioned schedule"
  ROUTINES ||--o{ ROUTINE_PAUSES : ""
  ROUTINES ||--o{ TASKS : "occurrences (materialised)"
  ROUTINES ||--o{ REMINDERS : "per occurrence"
  PEOPLE ||--o{ ROUTINES : "birthdays"
  CALENDAR_ACCOUNTS ||--o{ CALENDARS : ""
  CALENDARS ||--o{ EVENTS : ""
  EVENTS ||--o{ EVENT_CHANGES : "moves seen by sync"
  EVENTS ||--o{ TASK_EVENT_LINKS : ""
  TASKS ||--o{ TASK_EVENT_LINKS : "prep · followup · block…"
  SOURCES ||--o{ SUGGESTIONS : "extracted from"
  AUTOMATIONS ||--o{ AUTOMATION_RUNS : ""
```

Supporting tables without relationships worth drawing: `owner` (exactly one
row), `sessions`, `login_attempts`, `api_tokens`, `app_settings`,
`custom_fields`/`task_field_values`, `saved_views`, `templates`, `reviews`,
`push_subscriptions`, `notifications`, `activity_log`, `request_keys`,
`job_runs`, `backups`.

## 4.2 Table groups

| Group | Tables | Notes |
|---|---|---|
| Owner and security | `owner`, `sessions`, `login_attempts`, `api_tokens`, `app_settings` | Single tenant. `owner` holds time preferences (home/current zone, week start, rollover, working hours, capacity). |
| Organisation | `areas`, `projects`, `project_sections`, `people`, `tags`, `locations`, `custom_fields` | Areas own projects. A project's tasks inherit its area unless one is set. |
| Work | `tasks`, `checklist_items`, `task_dependencies`, `task_people`, `task_tags`, `task_field_values`, `notes`, `attachments`, `blobs`, `reminders`, `time_entries` | `tasks` holds one-off tasks, milestones **and** materialised routine occurrences. |
| Routines | `routine_groups`, `routines`, `routine_rules`, `routine_pauses` | A definition plus a versioned rule. Occurrences live in `tasks`. |
| Calendar | `calendar_accounts`, `calendars`, `events`, `event_changes`, `task_event_links` | A mirror of Google, plus local events and ICS subscriptions. |
| Attention | `notifications`, `push_subscriptions` | The outbox and the bell are one table. |
| Intelligence | `saved_views`, `templates`, `sources`, `suggestions`, `automations`, `automation_runs`, `reviews` | Everything AI or rule-made goes through `suggestions`. |
| Reliability | `activity_log`, `request_keys`, `job_runs`, `backups` | History, undo, idempotency, job bookkeeping, snapshots. |

## 4.3 Key decisions

### 4.3.1 Routine occurrences are `tasks` rows, created lazily

**Options considered**

| Option | For | Against |
|---|---|---|
| A. Generate every future instance as a row | Simple queries | Violates the brief (unbounded rows, clutter). Edits to a rule must rewrite thousands of rows. |
| B. Separate `routine_occurrences` table | Keeps `tasks` "clean" | Every task feature (checklist, notes, timer, people, reminders, dependencies, links, attachments) must be built twice, or made polymorphic. Every list query becomes a UNION. |
| **C. Occurrences are `tasks` with `kind='occurrence'`, created only when due or touched** ✔ | One completion path, one timer, one checklist model. A dependency on "this month's rent" just works. History is real rows. | `tasks` grows by about 1–3 k rows a year per frequent routine (negligible). Lists must filter `kind` deliberately (default views exclude occurrences except Today, Overview and Calendar). |

**The guarantee against duplicates:** `UNIQUE (routine_id, occurrence_key)`.
Materialising is always `INSERT … ON CONFLICT DO NOTHING`, so running it twice
(or from two processes) is a no-op. Verified (§4.9).

The **occurrence key** is the slot's *original* identity and never changes,
even if that occurrence is moved:

| Rule mode | Key format | Example |
|---|---|---|
| Timed slot | `YYYY-MM-DDTHH:MM` (local wall-clock of the original slot) | `2026-12-01T22:00` |
| Untimed (all day / week / month window) | the period's first date | `2026-12-01` |
| After completion | `n:<sequence>` | `n:17` |
| Quota | `q:<period start date>:<index>` (the period follows your week start, not ISO weeks) | `q:2026-11-30:2` |

Future occurrences are **computed** by the engine for display (Upcoming,
Calendar, previews). Acting on one (skip next Tuesday, move it, complete it
early) materialises it first. See [05](05-recurrence-engine.md).

### 4.3.2 Store lifecycle, derive the rest

`status` stores only lifecycle (`inbox`, `open`, `in_progress`, `waiting`,
`someday`, `done`, `skipped`, `canceled`, `missed`). *Scheduled*, *blocked*,
*overdue* and *carried over* are computed (PRD §2.6.2), so they can never
disagree with the data. A CHECK ties `completed_at` to terminal states in
both directions.

```sql
-- Derived flags, used by every list query. In the implementation this is a
-- view `task_state`; "today" is the owner's logical date, passed in via a
-- function or a session setting, so the view stays plain SQL.
SELECT t.*,
  (t.completed_at IS NULL AND t.scheduled_date > :today)                         AS is_scheduled,
  (t.completed_at IS NULL AND t.deadline_at < now())                             AS is_overdue,
  (t.completed_at IS NULL AND t.scheduled_date < :today
                          AND (t.deadline_at IS NULL OR t.deadline_at >= now()))  AS is_carried_over,
  (t.completed_at IS NULL AND (t.blocked_note IS NOT NULL OR EXISTS (
     SELECT 1 FROM task_dependencies d JOIN tasks b ON b.id = d.depends_on_id
     WHERE d.task_id = t.id AND b.completed_at IS NULL AND b.deleted_at IS NULL)))  AS is_blocked
FROM tasks t;
```

### 4.3.3 Scheduled and deadline are separate, each with civil and resolved values

`scheduled_date` + optional `scheduled_time` + optional `scheduled_tz` is what
you *said* ("Thursday at 2"). `scheduled_at` is the resolved instant, kept by
the app. Without a zone, the time is **floating** (your current zone), so a
"10 PM" task stays at 10 PM local when you travel. A job re-resolves floating
instants when `owner.current_tz` changes. Deadlines work the same way. An
untimed deadline resolves to 23:59:59 local, matching Specular's 11:59 PM convention.

### 4.3.4 People and roles

`task_people(task_id, person_id, role)` allows any number of people per role.
**No `responsible` row means you**, which keeps the common case free of extra
rows. You also exist as `people.is_self` (one row, enforced by a unique
partial index), so you can be *named* explicitly, as requester for instance.

| Question | Query shape |
|---|---|
| Delegated by me | open tasks with a `responsible` row whose person is not self |
| They asked me (commitments) | open tasks with `requester = X`, and no non-self `responsible` |
| Waiting on X | `status = 'waiting'` with a `waiting_on = X` row, **or** delegated to X |
| X's history | completed tasks with any role for X, ∪ `notes.person_id = X`, ∪ events whose attendees include X's email |

### 4.3.5 Versioned rules, with an override layer

`routine_rules` rows are versions with `effective_from`/`effective_until`.
"Change this and future occurrences" closes the current `base` version and
opens a new one, so past occurrences keep pointing at the rule that made them
(`tasks.rule_id`). A **temporary exception** ("during vacation, check messages
at 12 and 8 instead") is an `override` row for a date range that wins over the
base inside it. A CHECK requires an override to have an end. Pauses are
separate (`routine_pauses`, per routine, per group, or global when both are null).

### 4.3.6 History, undo and soft delete

- **`activity_log` is append-only.** Each user action gets a `batch_id`. A
  bulk edit of 40 tasks is one batch, so **one Undo**. Undo replays `before`
  for every row in the batch inside one transaction and marks it `undone_at`.
  Undo is refused (with a message) if a row has since changed (`version` mismatch).
- `deleted_at` soft delete feeds **Trash**. A daily job purges after 30 days
  and logs what it purged.
- "Frequently postponed" uses `times_postponed` (incremented whenever a
  scheduled date or deadline moves later), so Insights doesn't need to scan the log.

### 4.3.7 Idempotency everywhere it matters

| Risk | Guard |
|---|---|
| Offline capture replayed twice | `tasks.idempotency_key` (client UUID, unique) |
| Any POST retried (network blip, outbox replay) | `request_keys`: the first response is stored and replayed |
| Materialiser runs twice | `UNIQUE (routine_id, occurrence_key)` |
| Reminder scheduled twice | `notifications.dedupe_key` unique |
| The same AI suggestion proposed again | `suggestions.dedupe_key` unique |
| An automation firing twice for one event | `UNIQUE (automation_id, subject_key)` |
| A daily job running twice (restart, two instances) | `UNIQUE (job, run_key)` plus `pg_try_advisory_lock` |
| An event move applied twice | `event_changes.processed_at` |
| Two timers | Unique partial index on running `time_entries` (Specular's pattern) |

### 4.3.8 Integrity in the database, not only the app

The database itself enforces what must never happen, whichever code path
writes: no dependency cycles and no subtask ancestry cycles (triggers using
recursive CTEs, serialised with `pg_advisory_xact_lock` so two concurrent
transactions can't each add half of a cycle; tested with a real two-session
race), one owner row, one self person, one write-target calendar, one
running timer, and shape rules on reminders, notes, attachments, events and
occurrences.

### 4.3.9 Ordering

Manual order uses **fractional-index keys** (`rank text COLLATE "C"`). Moving
one item between two others writes one row (a key between its neighbours).
That's better than integer positions (which rewrite the list) or floats
(precision runs out after about 50 inserts at one spot). Ties break by `id`.

### 4.3.10 Search

- `tasks.search` is a generated `tsvector` (`english`: title weight A,
  description weight B) with a GIN index, queried with `websearch_to_tsquery`
  (supports `"quoted phrases"` and `-exclusions`).
- `title gin_trgm_ops` provides typo tolerance (`renew pasport` → *Renew
  passport*, similarity 0.81 in the check run) and duplicate detection.
- Names (people, projects) use trigram only, since stemming hurts names.
- Search ranks full-text first, then trigram, and returns grouped results
  (tasks, projects, people, routines, events) in one round trip.

### 4.3.11 Attachments

Files go in Postgres (`blobs`, deduplicated by SHA-256, capped at 25 MB each)
so that **backups and restores include them** and there's no second system to
run. That suits documents, receipts and photos at personal scale. The
`storage = 'object'` path (S3-compatible, e.g. Cloudflare R2) is in the schema
for when the total passes about 1 GB; see 07 for the trade-off.

## 4.4 Core query: Today

The heart of the app, in one round trip (sketch; the `task_state` view adds the derived flags):

```sql
-- $1 = logical-day start, $2 = logical-day end (instants), $3 = today (civil date)
SELECT * FROM task_state t
WHERE t.deleted_at IS NULL AND t.completed_at IS NULL
  AND t.status NOT IN ('someday')
  AND (t.start_after IS NULL OR t.start_after <= now())
  AND (
        t.deadline_at < $2                                    -- overdue or due today
     OR t.scheduled_date <= $3                                 -- scheduled today or carried over
     OR (t.kind = 'occurrence' AND t.window_start < $2)       -- routine window open or opening today
  )
UNION ALL
SELECT * FROM task_state t                                    -- done today, collapsed in the UI
WHERE t.completed_at >= $1 AND t.completed_at < $2 AND t.status = 'done';
```

Occurrences that open *later today* but haven't materialised yet are added
in memory by the engine (it materialises ahead by a short lead, 05 §5.7), so
Today never shows a gap.

## 4.5 Ranking: the attention score

Computed in TypeScript over the Today and Overview candidates (dozens of
rows, not thousands), so the weights stay readable and unit-tested:

| Signal | Weight (initial) | Reason chip |
|---|---|---|
| Deadline passed | +100 | *overdue 2 d* |
| Deadline within the remaining estimate × 2 | +60 | *due in 2 h · ~45m* |
| Routine window closes within 60 min | +50 | *window closes 1 PM* |
| Scheduled time reached | +40 | *scheduled 9:00* |
| Follow-up due | +35 | *waiting 6 d* |
| Blocks other open tasks | +10 per dependent (≤ +30) | *unblocks 3* |
| Priority urgent / high / low | +30 / +15 / −10 | *urgent* |
| Untouched for > 14 d while carried over | +10 | *carried 3×* |

The weights live in one table (`ATTENTION_WEIGHTS`, the ecosystem's "one
bounds table" rule) and can be tuned during weekly reviews.

## 4.6 Saved views: a filter AST, never SQL

`saved_views.query` stores a typed tree, validated by zod:

```json
{ "all": [
  { "field": "status", "op": "in", "value": ["open", "in_progress"] },
  { "field": "area", "op": "eq", "value": 3 },
  { "any": [ { "field": "deadline", "op": "within", "value": "P7D" },
             { "field": "tag", "op": "has", "value": "bills" } ] },
  { "not": { "field": "kind", "op": "eq", "value": "occurrence" } }
] }
```

A compiler turns it into parameterised SQL. Every `field` and `op` comes from
a fixed allow-list mapped to SQL fragments, and values only ever become `$n`
parameters (the ecosystem rule). The search operator syntax (`area:Home
due:<7d #bills -is:done`) parses into the same AST, so the search box and
saved views are one system.

## 4.7 Settings stored in `app_settings`

| Key | Shape |
|---|---|
| `nav` | `{ order: [...], hidden: [...], pinned: [{type, id}] }` |
| `defaults` | estimates per context, default reminders per kind, completed-collapse delay, follow-up cadence |
| `notify` | per category `{ mode: on/daily/weekly/off, channels }`, quiet hours, daily cap |
| `ai` | model per feature (`modelFor`), extraction on/off, source retention days |
| `anthropic_key`, `google_client_secret`, `vapid_private` | sealed (`secret = true`) |
| `backup` | interval, retention, off-site target |

## 4.8 Expected volumes (10 years)

| Table | Estimate | Notes |
|---|---|---|
| tasks (non-occurrence) | ~30 k | 8 a day |
| tasks (occurrences) | ~50–80 k | ~15–20 routines, some twice daily |
| activity_log | ~1 M | Partition by year, or prune `before`/`after` beyond 2 years, if ever needed |
| events | ~20 k | Synced window only (07) |
| notifications | ~100 k | Sent rows pruned after 90 days |
| blobs | < 2 GB | Above that, switch to object storage |

Every hot query has a partial index on live rows (`completed_at IS NULL AND
deleted_at IS NULL`), so active-view cost tracks *open* work, not history.

## 4.9 What was verified

`schema-checks.sql`, run on Postgres 16.15 against a fresh database:

```
PASS  only one owner row                       PASS  self dependency
PASS  only one self person                     PASS  2-step cycle
PASS  empty title rejected                     PASS  3-step cycle
PASS  time without date rejected               PASS  own parent
PASS  done needs completed_at                  PASS  parent cycle
PASS  completed_at needs terminal status       PASS  unknown role
PASS  missed only for occurrences              PASS  second running timer
PASS  override rule must have an end           PASS  absolute reminder needs at
PASS  schedule mode needs freq                 PASS  reminder needs exactly one owner
PASS  re-materialising the same slot is a no-op PASS  note needs a subject
PASS  occurrence needs routine + key           PASS  bad push channel
PASS  plain task cannot carry routine_id       PASS  one write-target calendar
PASS  expire marks missed                      PASS  google calendar needs account
PASS  fts: Renew passport                      PASS  timed event needs times
PASS  trigram typo: Renew passport (0.81)      PASS  duplicate notification key
PASS  updated_at touched
```

**Concurrency race:** session 1 inserted dependency A→B and held its
transaction open. Session 2 inserted B→A at the same time. Session 2 waited
on the advisory lock, then raised *"dependency … would create a cycle"* once
session 1 committed. Exactly one row remained.

## 4.10 How it becomes migrations

| Phase (08) | Migrations |
|---|---|
| 0 Foundation | `001_extensions_and_touch`, `002_owner_security_settings`, `003_activity_jobs_backups_request_keys` |
| 1 Core tasks | `004_areas_projects_sections`, `005_people_tags_locations`, `006_tasks`, `007_task_children` (checklist, dependencies, people, tags, notes, attachments, blobs, time entries), `008_saved_views` |
| 2 Routines | `009_routines` (groups, routines, rules, pauses) |
| 3 Notifications | `010_reminders_notifications_push` |
| 4 People and Waiting On | none: the tables exist from Phase 1 |
| 5 Projects depth | `011_custom_fields_templates` |
| 6 Calendar | `012_calendar` |
| 7 Intelligence | `013_sources_suggestions_automations_reviews` |

Each is additive and safe on existing rows (the ecosystem rule), and each is
covered by the DB suite, which applies every migration to an empty database
and to a seeded one.
