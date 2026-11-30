# 2 · Product requirements

**Working name:** Ash Tasks (`ash/tasks`). This is a placeholder; see the open questions in [07](07-constraints-credentials-decisions.md).
**Owner:** one person. Single user, single tenant (see 07 §7.4).
**Status:** draft for approval. Nothing here is built yet.

---

## 2.1 Purpose

One place for every personal responsibility: one-off tasks, routines, chores,
projects, appointments, commitments to and from other people, follow-ups,
maintenance and long-term goals. It must be trusted enough to be the **only**
place these live, for years.

The measure of success: **nothing you are responsible for lives only in your
head, and opening the app tells you what needs you, in under five seconds.**

## 2.2 Principles

These are the tie-breakers for every later decision.

1. **Capture costs one line.** A title is the only required field, everywhere.
   Structure can be added later, or inferred from the line itself.
2. **Complexity lives underneath.** Each advanced capability (recurrence
   policies, dependencies, relative scheduling) has a sensible default and
   stays out of sight until used. A field with a value always shows; an empty
   one hides behind *More*.
3. **Show what needs you, hide what doesn't.** Future occurrences, completed
   work and parked ideas don't take up space on active screens.
4. **Missed is information, not guilt.** No streak-shaming, no scores, no red
   walls of overdue routines. Analytics describe; they never grade.
5. **Never lose data, never lie.** Every change is logged and can be undone.
   Backups are automatic. An integration is shown as connected only when it
   has actually synced. Derived values (estimates, suggestions) are labelled as such.
6. **Suggestions wait for you.** Anything created by AI, by rules or by sync
   that changes your plan is a *suggestion* until you accept it.
7. **Consistent with the ecosystem:** same look, same stack, same rules as
   Specular and Ash Health (see [01](01-ecosystem-audit.md)).

## 2.3 Scope

**In scope (the complete system; delivery is phased in [08](08-implementation-plan.md)):**
everything in §2.6–§2.9.

**Out of scope, deliberately:**

| Not included | Why / instead |
|---|---|
| Multiple users or shared workspaces | A personal system. Delegated people are *records*, not accounts. They're reached by message deep links (§2.7.9). |
| Native iOS/Android apps | An installable PWA, plus iOS Shortcuts for capture (07 §7.3) |
| Reading iMessage / WhatsApp / SMS directly | No API exists for personal chats. Capture is by share, forward, paste or Shortcut. |
| Gamification, points, productivity scores | Principle 4 |
| Location-triggered reminders (geofencing) | PWAs can't run background location. Location is used for filtering and batching errands instead. |
| Sharing data with the Specular board | Independent by design. An optional read-only bridge is listed in [09](09-challenges-and-additional-features.md). |

## 2.4 Core scenarios

Each of these must be smooth end to end. They become the E2E test suite.

| # | Scenario | What "smooth" means |
|---|---|---|
| S1 | **Morning glance.** Open the app. | Overview shows, in this order: what needs attention now, today's timeline, overdue items, routines due, appointments coming up, waiting-ons that need a nudge, and projects that need attention. Loads in < 1 s. |
| S2 | **Quick capture on the phone.** "Call dentist about crown tomorrow 3pm" | It's saved before the keyboard closes, scheduled for tomorrow at 15:00. No form appears. |
| S3 | **Message routine.** Every day at 10 AM and 10 PM: Texts, WhatsApp, iMessage. | At 10:00 the *Morning messages* occurrence appears in Today with three checkboxes. Ticking all three completes it. If it's not done by its window's end, it quietly goes to history as *missed*. The 10 PM one appears independently. Nothing ever piles up. |
| S4 | **Email once a day.** | One occurrence per logical day, completable any time that day. A missed day disappears. |
| S5 | **Rent on the 1st.** | Appears on the 1st, has a deadline on the 5th, and is **carried forward**: an unpaid month stays visible and overdue, and next month's appears beside it. |
| S6 | **Delegation.** "Ask Sam to book the venue, need it by Friday" | Sam is *responsible*, you're the *requester*. It shows in Waiting On with its age, a follow-up reminder fires if there's no update by Wednesday, and one tap opens WhatsApp with a drafted nudge. |
| S7 | **Request from someone.** Mom asks you to fix her printer. | Mom is the *requester*, you're *responsible*. It shows on Mom's profile under *Commitments to Mom*. |
| S8 | **Appointment with prep.** Dentist Thursday 2 PM, "bring insurance card" the night before, "book follow-up" after. | Both tasks are linked with offsets. Google moves the appointment to Friday, and both tasks move (or ask first, per setting). |
| S9 | **Project.** "Move apartment by March 1" | Has sections, milestones, dependencies (can't book movers before signing the lease), progress, and list, board and timeline views. |
| S10 | **Weekly review.** | A guided pass: empty the inbox, check each active project has a next action, review waiting-ons, look at next week's load against capacity, and process suggestions. |
| S11 | **Travel.** Fly to London for a week. | Floating routines (messages at 10/22) follow local time. Fixed-zone items (a New York call) keep their real instant. One tap pauses the *Household* routine group for the week. |
| S12 | **Recovery.** A bad import. | Restore yesterday's backup from Settings, after the app backs up the present first. |

## 2.5 Concepts (glossary)

| Term | Meaning |
|---|---|
| **Task** | Something you (or someone) must do. The unit everything else attaches to. |
| **Subtask** | A task whose `parent` is another task. A full task: it has dates, people and so on. |
| **Checklist item** | A lightweight tick-box inside a task. It has text and done, nothing else. |
| **Routine** | A *definition* of something recurring: its rule, times, windows and missed policy. It is never itself completed. |
| **Occurrence** | One instance of a routine, identified by its *occurrence key* (the slot it was scheduled for). It is stored as a task row **only once it is due, or once you act on it**. Future ones are computed, not stored. |
| **Window** | The period in which an occurrence counts as on time (e.g. 10:00–13:00, or "any time today"). |
| **Missed policy** | What happens when a window closes undone: *expire*, *carry one*, *carry each*, or *ask*. See [05](05-recurrence-engine.md). |
| **Project** | A finite outcome with completion criteria. It ends. |
| **Area** | An ongoing sphere of responsibility (Home, Health, Finances, Family). It never ends. |
| **Person** | Anyone involved in your responsibilities. **You** are a person record too (`is_self`). |
| **Event** | A calendar appointment, from Google or local. It is linkable to tasks but never *is* a task. |
| **Time block** | A task given a start time and duration on the calendar. |
| **Logical day** | Your day, from the *day rollover* hour (default 04:00) to the next one. A 1 AM tick still counts toward the day you were finishing. |
| **Suggestion** | A proposed change (from AI, rules or calendar sync) that waits for your approval. |
| **View** | A saved filter, sort, grouping and layout. |

## 2.6 The task

### 2.6.1 Fields

Only **title** is required. Everything else is optional and hidden until set
(principle 2).

| Field | Type | Notes |
|---|---|---|
| Title | text (≤ 500) | Required |
| Description | markdown | What it is. Shown in the detail view. |
| Notes log | timestamped entries | A running record ("Called, left voicemail 11/30"). It feeds person history. |
| Status | enum | See §2.6.2 |
| Priority | urgent · high · normal · low | Default normal, as in Specular |
| **Scheduled** (do date) | date + optional time + optional duration | When you *plan* to do it. Passing it isn't a failure: the task carries into Today. |
| **Deadline** | date + optional time | When it *must* be done. Only deadlines make a task **overdue**. |
| Start after (defer) | instant | Hidden from active views until then (snooze) |
| Estimate | minutes | Defaults by context: from its template, routine, or the area's typical value |
| Actual | minutes | The sum of timer entries, editable at completion |
| Project / section | ref | |
| Area | ref | Inherited from the project unless set |
| People | many, each with a **role**: requester · responsible · involved · waiting on | Responsible defaults to you (§2.7.9) |
| Tags | many | Includes *contexts* (`@phone`, `@errands`) as a tag kind |
| Custom fields | typed values | e.g. *Amount* on bills |
| Subtasks | tasks | Any depth in the data; the UI shows two levels and links deeper |
| Checklist | items | |
| Attachments | files + links | |
| Dependencies | task refs | "Can't start until X is done", with an optional lag |
| Reminders | many | Absolute, or relative to scheduled time, deadline, window or a linked event |
| Calendar links | event refs + relation | prep · follow-up · during · block · related, with an offset |
| Recurrence | via routine | A task never recurs by itself. Adding a repeat turns it into a routine (one engine; see 09 §9.1). |
| Location | ref | |
| Energy | low · medium · high | Optional, for contextual suggestions |
| Outcome | text | Optional at completion ("approved", "declined"), used by conditional follow-ups |
| History | activity log | Created, edited, rescheduled, completed, reopened, with the source of each |

### 2.6.2 States

The brief lists nine states. **Storing all nine as one field would let them
contradict each other.** For example, a "scheduled" task whose date was cleared,
or a "blocked" task whose blocker was finished. So **six lifecycle states are
stored** and the rest are **derived** from the data. The UI shows all of them.

| Stored `status` | Meaning | Terminal? |
|---|---|---|
| `inbox` | Captured, not yet triaged | — |
| `open` | Active (the brief's *pending*) | — |
| `in_progress` | Started | — |
| `waiting` | Waiting on a person or thing (a `waiting on` person, or free text) | — |
| `someday` | Parked: not active, not forgotten *(added; see 09)* | — |
| `done` | Completed | ✓ |
| `skipped` | Deliberately not done (usually an occurrence) | ✓ |
| `canceled` | No longer needed | ✓ |
| `missed` | **Occurrences only.** The window closed undone under the *expire* policy. Set by the engine. | ✓ |

| Derived state | Rule |
|---|---|
| **Scheduled** | Non-terminal, with a scheduled date in the future |
| **Blocked** | Non-terminal, and any dependency is non-terminal, *or* a manual `blocked_note` is set |
| **Overdue** | Non-terminal, and the deadline has passed |
| **Carried over** | Non-terminal, and the scheduled date has passed (no deadline breach) |
| **Due today / soon** | Deadline within the logical day / within N days |

**Transitions:** any non-terminal state can move to any other. Terminal
states can be reopened (to `open`). Each transition is recorded in history.
Completing a task with open subtasks asks whether to complete them too.
Completing a dependency unblocks its dependents and can notify you.

## 2.7 Functional requirements

IDs are referenced by the acceptance criteria in [08](08-implementation-plan.md).

### 2.7.1 Capture
- **CAP-1** A global quick-add from every page: `q`, or the ＋ button
  (bottom-right on phones). It saves on Enter, with only a title.
- **CAP-2** Natural-language parsing with a live preview of the recognised
  tokens. Each recognised token is a chip you can remove before saving.
  Grammar (see 05 §5.12 for recurrence):
  `tomorrow 3pm` (scheduled) · `by fri 5pm` / `due 12/5` (deadline) ·
  `every weekday at 10am and 10pm` (→ routine) · `#tag` · `@person` ·
  `+Project` · `^Area` · `!urgent`/`!!` · `~30m` (estimate) ·
  `for 1h` (block duration) · `waiting on @Sam` · `remind me 1h before`.
- **CAP-3** Anything unrecognised stays in the title. The parser never drops words.
- **CAP-4** By default a capture with no project, area or date goes to the **Inbox**.
- **CAP-5** Duplicate check on save: a similar open title (trigram ≥ 0.6) shows
  *"Looks like 'X' already exists"* with **Open it** / **Add anyway**.
- **CAP-6** Capture from outside the app: iOS Shortcut / Siri and any HTTP
  client via a scoped API token, the PWA share target (Android/desktop), and
  an optional email-in address (07).
- **CAP-7** Offline capture: queued on the device, sent when back online, with
  an idempotency key so a retry never creates a duplicate.
- **CAP-8** Templates: create a task, checklist or whole project from a saved
  template, with variables (e.g. `{{destination}}`).

### 2.7.2 Inbox
- **INB-1** Lists untriaged captures and pending **suggestions** (AI, sync, rules) in separate groups.
- **INB-2** Fast triage per item, with the keyboard or a swipe: set area or project, schedule, deadline, *someday*, delete, convert to routine.
- **INB-3** Bulk triage (select many → set area / schedule / tag).
- **INB-4** The sidebar shows the inbox count. The Overview nudges when items are older than 3 days.

### 2.7.3 Today
- **TOD-1** For the current **logical day**: overdue (deadline passed), due today,
  scheduled today, carried over, routine occurrences whose window is open or
  opens today, and today's events (read-only, as context).
- **TOD-2** Two layouts: **List** (grouped *Now / Later today / Done*) and
  **Timeline** (events, time blocks and timed occurrences on an hour axis,
  with a current-time line).
- **TOD-3** Capacity bar: estimated work against available time (working hours minus busy events).
- **TOD-4** Later-today occurrences show dimmed ("10 PM · Evening messages"),
  not as separate clutter. Completed items collapse into *Done today* (configurable: collapse, hide, or keep inline).
- **TOD-5** **Plan my day** (optional ritual): pull candidates from carried-over,
  due-soon and suggested items into today, within capacity.
- **TOD-6** **End my day** (optional ritual): review what's left, then reschedule,
  defer or leave each item. Turns the logical day over early or late.

### 2.7.4 Upcoming
- **UPC-1** The next 14 days (configurable): a day-by-day agenda of scheduled
  tasks, deadlines, events and routine occurrences.
- **UPC-2** Routines show **only their next occurrence** per routine by default
  (*"Evening messages · daily · next 10 PM"*). A toggle expands every occurrence.
- **UPC-3** Week load bars (Specular's *week ahead*), and drag a task to a day to reschedule it.

### 2.7.5 All Tasks
- **ALL-1** Every non-occurrence task, with filter, sort and group by any field.
  Grouped by area by default.
- **ALL-2** Multi-select with bulk actions: status, schedule, deadline, project,
  area, tags, people, priority, delete. Bulk actions undo as one step.
- **ALL-3** Can be saved as a **view** (§2.7.15).

### 2.7.6 Routines
- **ROU-1** Create from quick-add text or a form, with a live plain-English
  summary (*"Every day at 10 AM and 10 PM"*) and a preview of the next 10 occurrences.
- **ROU-2** Everything in [05](05-recurrence-engine.md): multiple times per
  day, daily/weekly/monthly/yearly, specific weekdays, nth-weekday, intervals,
  completion-based, flexible windows, start/end/count, quotas (*3× a week*),
  pause/resume, temporary exceptions, per-routine missed policy, timezone
  modes, and groups.
- **ROU-3** Edit scope prompt: **this occurrence / this and future / all**.
  History is never rewritten.
- **ROU-4** Each routine shows its adherence history (done / missed / skipped
  per period) as a neutral calendar strip. No streak counters by default.
- **ROU-5** Groups (*Communication*, *Household*…) can be paused or resumed together.
- **ROU-6** Presets that set the missed policy and window for you:
  *Communication check*, *Chore*, *Bill / payment*, *Maintenance (after
  completion)*, *Habit (N× per period)*, *Anniversary*.

### 2.7.7 Projects
- **PRJ-1** Name, outcome / completion criteria, area, status (planning · active · on hold · done · archived), start, target date, hard deadline, description, attachments, notes.
- **PRJ-2** Sections (ordered), milestones (dated tasks of kind *milestone*), and nested tasks.
- **PRJ-3** Dependencies between tasks and milestones, with cycle prevention.
- **PRJ-4** Progress: done/total, optionally weighted by estimate. Milestone progress. Projected finish from velocity (labelled as an estimate).
- **PRJ-5** Views: **List** (by section), **Board** (columns = sections or
  status), **Calendar**, **Timeline** (bars from scheduled→deadline,
  milestones as diamonds, dependency arrows).
- **PRJ-6** **Needs attention** flags: no next action, stalled (no activity in N days), deadline at risk (remaining estimate > remaining capacity), overdue milestone, blocked chain.
- **PRJ-7** Create from template. Save as template.

### 2.7.8 Areas
- **ARE-1** Name, colour, icon, description, and a *standard* ("what good looks like here").
- **ARE-2** An area page shows its active projects, its routines, its loose
  tasks, and its waiting-ons, with an optional review cadence that feeds the
  weekly review.

### 2.7.9 People
- **PPL-1** Profile: name, nickname, relationship, contact methods (phone,
  email, WhatsApp), preferred channel, birthday, notes, optional *keep in touch every N days*.
- **PPL-2** Task roles: **requester** (asked for it) · **responsible** (must
  do it) · **involved** · **waiting on** (whose response or action you need).
  Several people per role.
- **PPL-3** The profile shows: *They asked me* (open, you responsible) ·
  *I'm waiting on them* · *Delegated to them* (they're responsible) · *Involved* ·
  linked appointments · history (completed items, notes log entries, past events).
- **PPL-4** **Nudge**: one tap opens the preferred channel with a drafted
  message (`sms:`, WhatsApp `wa.me`, `mailto:`) and logs a follow-up note.
- **PPL-5** Birthdays become yearly occurrences automatically, with optional lead-time prep.

### 2.7.10 Waiting On
- **WAI-1** Everything with status `waiting`, *and* every open task whose
  responsible person isn't you (delegated). No double entry.
- **WAI-2** Sorted by age. Each item shows who or what, since when, expected
  by, and when you last followed up.
- **WAI-3** Follow-up cadence per item (default from settings). Due follow-ups surface in Overview and notify.
- **WAI-4** Resolving one asks: *done*, *back to me* (status `open`, you responsible), or *still waiting* (pushes the next follow-up).

### 2.7.11 Calendar
- **CAL-1** Day, week and month views of events, time blocks, scheduled and
  deadline tasks, and timed occurrences. Each layer can be switched off.
- **CAL-2** Drag a task from a side tray onto the grid to time-block it.
  Drag or resize to reschedule.
- **CAL-3** Google Calendar two-way for *blocks*, read for other calendars (see [06](06-calendar-and-notifications.md)).
- **CAL-4** Link tasks to an event with a relation and offset. Event moves
  propagate by rule (auto / ask / never).
- **CAL-5** Conflict detection: overlapping busy items, blocks outside working hours, and days over capacity.
- **CAL-6** ICS export feed (subscribe from Apple or Google), and read-only ICS import subscriptions.

### 2.7.12 Overview (the default page)
- **OVR-1** Tiles: **Overdue** (salmon) · **Due today** (yellow) · **Waiting — needs a nudge** (charcoal) · **Routines due now** (dark). Each opens its list.
- **OVR-2** **Needs you now**: at most 5 items ranked by the attention score
  (§2.7.17), each with a reason chip (*deadline in 2 h*, *window closes 1 PM*,
  *follow-up due*).
- **OVR-3** Today's timeline (compact), routines due (each checklist inline),
  appointments in the next 48 h with their prep status, Waiting On (oldest 5),
  projects needing attention, and week load.
- **OVR-4** No future occurrences, no completed items, no someday items.
  Every section hides itself when empty, so the page shrinks on a quiet day.

### 2.7.13 Archive
- **ARC-1** Completed, canceled, skipped and missed items (searchable, filterable by date and area), archived projects and areas, and **Trash** (soft-deleted, restorable for 30 days, then purged by a job).
- **ARC-2** Active views hide completed items after a configurable delay
  (immediately / end of day / 7 days). They're always in Archive.

### 2.7.14 Search
- **SRC-1** Global search (`/` or `⌘K`) across tasks, notes, descriptions, projects, areas, people, routines and events. Typo tolerant (trigram) and ranked (full-text).
- **SRC-2** Operators, shared with views: `is:waiting area:Home due:<7d @Sam #bills -is:done`.
- **SRC-3** The command palette (`⌘K`) also runs actions: *New project*, *Go to Mom*, *Pause Household*, *Start focus*.

### 2.7.15 Saved views and smart filters
- **VIE-1** Any filter, sort, group and layout (list, board, calendar) can be saved with a name and icon, and pinned to the sidebar.
- **VIE-2** Built-in smart views: *Quick wins (≤ 15 min)*, *Errands*, *Calls*, *Stale (untouched 30 d)*, *No date*, *Bills this month*, *Frequently postponed*.

### 2.7.16 Notifications and reminders
- **NOT-1** Channels: in-app bell (always), Web Push (installed PWA), and optional email digest and Discord webhook. Configured per category.
- **NOT-2** Reminder types: absolute, relative to scheduled, deadline, window start or end, or a linked event. Default reminders come from settings, per kind.
- **NOT-3** Routine windows can notify when they open (*"Evening messages — Texts, WhatsApp, iMessage"*), with **Done** and **Snooze** actions on the notification where the platform supports them.
- **NOT-4** Quiet hours, a daily cap, and digest modes (immediate / daily / weekly / off) per category, as in Ash Health. Stale reminders (missed by > 2 h, e.g. after downtime) are never sent late, except critical ones.
- **NOT-5** Overdue items notify **once**. They are never re-nagged on a timer (principle 4).

### 2.7.17 Intelligence
- **INT-1** **Attention score** (explainable, no machine learning): deadline proximity against remaining estimate, an open routine window closing soon, a scheduled time now or passed, priority, a follow-up due, a blocker of others, and how long since touched. Every ranked item shows *why*.
- **INT-2** **Rescheduling suggestions**: for overdue or carried-over items, propose days with free capacity, respecting deadlines and dependencies. Accept all, some, or none.
- **INT-3** **Workload estimation**: per-day load from estimates, occurrences, events and blocks, against capacity.
- **INT-4** **Contextual suggestions**: "You have 25 minutes before your 2 PM; these fit" · "You're at *Home*: 3 home tasks" (from the tag or context you pick, not GPS).
- **INT-5** **Duplicate detection** at capture and as a weekly-review item.
- **INT-6** **Daily review** (End my day) and **Weekly review** (§S10), guided, resumable, and recorded.
- **INT-7** **Focus mode**: one task full-screen with its checklist, timer and notes. *What next?* picks the next task to fit 15 / 30 / 60 / 120 minutes (the Specular pattern).
- **INT-8** **AI extraction** (optional; needs an Anthropic key): paste or forward a message, email or note, and receive **suggestions** (tasks, people, dates, waiting-ons) with the source quoted. **Nothing is created until approved**, and edits before approval are kept.
- **INT-9** **Follow-up reminders** generated from waiting-ons and *keep in touch* cadences.
- **INT-10** **Conditional follow-ups** (automations): *when* X is completed / its outcome is Y / a waiting-on passes its expected date, *then* create task Z from a template. Each run is logged.

### 2.7.18 Insights
- **INS-1** Completion history (per day, week and month; per area and project).
- **INS-2** Routine adherence (done / missed / skipped share per routine). Skipped and paused don't count against you.
- **INS-3** Time by area and project (tracked), estimated against actual (ratio and distribution per area).
- **INS-4** Frequently postponed (reschedule count, top N) with a gentle prompt: *break it down, delegate, or drop it?*
- **INS-5** Overdue load over time. Outstanding commitments (others asked you). Delegated aging. Weekly workload distribution. Project progress over time.
- **INS-6** Every chart has a table alternative and a CSV export.

### 2.7.19 Settings
- **SET-1** Profile: name, **home timezone + current timezone**, week start, day rollover, working hours per weekday, daily capacity, date and time formats.
- **SET-2** Navigation: show, hide and reorder sidebar items; pin views, projects, areas and people.
- **SET-3** Defaults: estimate per context, reminder defaults, completed-item collapse, Inbox behaviour, follow-up cadence.
- **SET-4** Notifications: channels, categories, quiet hours, caps, and a test push.
- **SET-5** Integrations: Google Calendar (connect, choose calendars, write calendar, last sync, errors), Anthropic key, email-in, API tokens.
- **SET-6** Security: password, TOTP enrolment and recovery codes, signed-in devices (revoke one or all), login history.
- **SET-7** Data: export (JSON, CSV, ICS), import (JSON, CSV; Todoist/TickTick in a later phase), backups (list, download, restore, schedule, off-site copy), Trash.

## 2.8 Non-functional requirements

| Area | Requirement |
|---|---|
| **Performance** | Server p95 < 150 ms for page HTML at 20 k tasks / 50 k occurrence rows. Quick-add shows the saved state in < 100 ms (optimistic), confirmed in < 500 ms. The Overview's first contentful paint is < 1 s on a mid-range phone over 4G. |
| **Durability** | Postgres is the source of truth; the browser never is (only caches and the offline outbox). Automatic backups (07 §7.6). RPO ≤ 3 h for in-app snapshots; restore tested in CI. |
| **Correctness** | The recurrence engine is deterministic and fully unit-tested across DST zones (05 §5.14). Jobs are idempotent: running any job twice changes nothing the second time. |
| **Concurrency** | Optimistic locking (`version`) on edits from two devices. A stale save is refused with "changed on another device", showing a diff. |
| **Security** | Password + TOTP, server-side sessions, CSRF Origin check, CSP, parameterised SQL, sealed secrets, rate limits, every route behind auth (with a test). Separate database and secrets from the other sites. |
| **Privacy** | No third-party analytics or trackers. Fonts from Google Fonts only, as in the ecosystem (self-hosting is an option). AI calls send only the text you chose to process. |
| **Accessibility** | WCAG 2.2 AA: contrast checked against the dark tokens, full keyboard operation, visible focus, ARIA for drag-and-drop with keyboard alternatives, reduced motion, 44 px touch targets. |
| **Responsive** | 360 px and up with no sideways scroll; the phone layout follows the ecosystem pattern (01 §1.2). |
| **Installable** | A PWA manifest, service worker, app-shell cache, offline read of Today and Overview (last synced), and an offline capture outbox. |
| **Observability** | Structured `[area]` logs, a job-runs table, an integration status page, and `/healthz`. |
| **Maintainability** | The ecosystem's layer rules. Additive migrations. Typecheck, unit, DB and E2E suites in CI. ARCHITECTURE.md kept current. |

## 2.9 Measures of success (for the system, not for you)

- The capture-to-triage median falls below 24 h, and the inbox is empty at least weekly.
- No responsibility is "only in your head": tracked through the weekly-review prompt *"anything not in the system?"*.
- Zero data-loss incidents. Every restore drill passes.
- The Overview's *Needs you now* matches what you'd have picked yourself (spot-checked during weekly reviews; tune the score weights).
