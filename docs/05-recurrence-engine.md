# 5 · The recurrence engine

Everything that repeats goes through this one engine: routines, chores,
communication checks, bills, maintenance, habits and birthdays. A task never
repeats on its own (09 §9.1). This document is the contract the implementation
and its tests are written against.

## 5.1 Requirements it must meet

From the brief: persistent definitions with independently tracked
occurrences, and **no unbounded generation**; multiple occurrences per day;
daily, weekly, monthly and yearly; specific weekdays; custom intervals;
completion-based; flexible windows; start and end dates; skip one; edit one
or the future; pause and resume; temporary exceptions; configurable missed
behaviour; history; timezone and DST handling; groups. Communication checks
must never become a backlog, and payments must carry forward.

## 5.2 Vocabulary

| Term | Definition |
|---|---|
| **Routine** | The definition (`routines`): title, template, missed policy, group. |
| **Rule version** | `routine_rules` row: the schedule, valid for `[effective_from, effective_until)`. Layer `base` or `override`. |
| **Slot** | One scheduled point the rule produces: a civil date, plus a local time for timed rules (`2026-12-01 22:00`). Pure data, never stored. |
| **Occurrence key** | The slot's permanent identity string (04 §4.3.1). |
| **Window** | `[window_start, window_end)`: the instants during which the occurrence is *on time*. |
| **Materialise** | Insert the occurrence as a `tasks` row (`kind='occurrence'`). Idempotent. |
| **Virtual occurrence** | A slot computed for display that has no row yet. |
| **Logical day** | `[rollover, next rollover)` in the owner's current zone. Default rollover 04:00. |
| **Floating / fixed** | A rule with `tz = null` follows the owner's *current* zone. A rule with an IANA zone is pinned to it. |

## 5.3 Shape of the code

The engine is **pure TypeScript with no I/O**. It takes a clock and zone
data as inputs, so every behaviour is unit-testable and deterministic. It runs
on the server, and the parser and preview also run in the browser for the
quick-add preview (01 §1.10). The database layer is a thin wrapper.

```
src/time/          (shared with the parser, deadlines and notifications)
  civil.ts        civil-date arithmetic on 'YYYY-MM-DD' (add days/months, weekday, nth weekday,
                  last day of month, period starts by week_start). No Date objects, no zones.
  zone.ts         civil date + time + zone → instant, with explicit DST disambiguation ('compatible');
                  instant → civil in a zone. Built on Intl (no tz library).
  logicalday.ts   the logical day: [rollover, next rollover) for a date, and the date for an instant
src/recurrence/
  rule.ts         the Rule type, zod schema, normalise(), validate()
  expand.ts       expand(ruleVersions, pauses, range) → Slot[]    (the core)
  window.ts       windowFor(slot, rule, prefs) → [start, end) instants
  keys.ts         occurrenceKey(slot) and parse back
  policy.ts       missed-policy decisions: given open occurrences + now → transitions
  describe.ts     rule → plain English ("Every weekday at 10 AM and 10 PM")
  parse.ts        natural language → partial rule ("every other Tuesday at 7pm")
  rrule.ts        RFC 5545 RRULE ⇄ rule (import from Google / ICS, export to ICS)
src/db/routines.ts         SQL: load routines + rules + pauses; upsert occurrences; transitions
src/jobs/materialize.ts    the per-minute job (§5.7)
```

**Why build it in-house and not use an RRULE library?** The brief needs
things RRULE can't express: per-slot labels and windows, completion-based
and quota modes, missed policies, override layers, and the logical day. The
JS RRULE libraries also have a history of DST and timezone defects. The
civil-date core is small (date arithmetic over strings, as Specular already
does in `parse/derive.ts`), and RFC 5545 is still supported at the edges
(`rrule.ts`) for Google and ICS interop. The Temporal API would simplify
`zone.ts` but isn't available unflagged on Node 22. `zone.ts` is written so it
can be swapped for Temporal later without touching anything else.

## 5.4 The rule model

```ts
type Rule =
  | ScheduleRule      // calendar-based: "every Tuesday at 8 PM"
  | AfterCompletionRule  // "90 days after I last did it"
  | QuotaRule;        // "3 times a week, any days"

interface Common {
  effectiveFrom: CivilDate; effectiveUntil?: CivilDate;   // version range
  layer: "base" | "override";
  tz: string | null;                                       // null = floating
}

interface ScheduleRule extends Common {
  mode: "schedule";
  freq: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;                    // ≥ 1, anchored to startDate
  byWeekday?: WeekdaySpec[];           // "MO" | {n: 2, day: "TU"} | {n: -1, day: "FR"}
  byMonthDay?: number[];               // 1..31, -1..-31
  byMonth?: number[];                  // 1..12
  bySetPos?: number[];                 // ±1..366, filters the period's set
  startDate: CivilDate; endDate?: CivilDate; count?: number;
  overflow: "clamp" | "skip";          // the 31st in a 30-day month, 2/29 in a common year
  times: Slot[];                       // [] = untimed
  untimedWindow: "day" | "week" | "month" | "flex";
  windowBeforeDays?: number; windowAfterDays?: number;     // flex
  deadlineDays?: number;               // bills: due N days after the occurrence date
}
interface Slot { at: "HH:MM"; label?: string; windowBeforeMin?: number; windowAfterMin?: number }

interface AfterCompletionRule extends Common {
  mode: "after_completion"; afterInterval: number; afterUnit: "day" | "week" | "month" | "year";
  at?: "HH:MM";                        // optional time on the due day
  startDate: CivilDate;                // first due date if never completed
}

interface QuotaRule extends Common {
  mode: "quota"; quotaTarget: number; quotaPeriod: "day" | "week" | "month";
  startDate: CivilDate; endDate?: CivilDate;
}
```

There is deliberately **no hourly frequency**. "Every 4 hours" is expressed as
explicit times (`08:00, 12:00, 16:00, 20:00`), which reads clearly, handles DST
correctly and can be labelled.

## 5.5 Expansion: `expand(versions, pauses, [from, to)) → Slot[]`

Expansion works entirely on **civil dates**. Zones only enter in §5.6.

```
for each civil date d in [from, to) (bounded, see below):
  v ← the version governing d:
        an override with effective_from ≤ d < effective_until, if any,
        else the base with effective_from ≤ d < (effective_until ?? ∞)
  if no v, or d < v.startDate, or d > v.endDate → continue
  if d is inside any pause (routine, its group, or global) → continue (paused, never "missed")
  if matches(v, d):
     emit one slot per v.times entry (or one untimed slot)
stop after `count` slots (counted from startDate, across the version's whole life)
```

`matches(v, d)` follows **RFC 5545 semantics** for the supported subset, so
RRULE import and export round-trip:

| freq | Period | Interval anchor | Expansion / filter |
|---|---|---|---|
| daily | the day | days since `startDate` ≡ 0 (mod interval) | `byWeekday`, `byMonthDay` and `byMonth` filter |
| weekly | the week, starting on the owner's `week_start` (WKST) | weeks between the period start of `startDate` and of `d` ≡ 0 (mod interval) | `byWeekday` expands (default: `startDate`'s weekday) |
| monthly | the month | months since `startDate` ≡ 0 (mod interval) | `byMonthDay` and/or `byWeekday` with ordinals (`2TU`, `-1FR`) expand. Default: `startDate`'s day-of-month. |
| yearly | the year | years ≡ 0 (mod interval) | `byMonth` + `byMonthDay` / `byWeekday` expand. Default: `startDate`'s month and day. |

Then `bySetPos` picks from the **sorted set of candidates in each period**
(e.g. `freq=monthly; byWeekday=MO..FR; bySetPos=-1` = the last weekday of the month).

**Overflow** (RFC 5545 *skips* invalid dates; this engine's default is **clamp**,
which matches what people mean):

| Rule | `clamp` (default) | `skip` (RFC behaviour) |
|---|---|---|
| Monthly on the 31st | Feb 28/29, Apr 30, … | Only months with a 31st |
| Monthly on the 30th | Feb 28/29 | Not in February |
| Yearly on 2/29 | 2/28 in common years | Only leap years |

When exporting to RRULE, `clamp` on day N is written as
`BYMONTHDAY=28,…,N;BYSETPOS=-1` (day 31 as `BYMONTHDAY=-1`), so Google and ICS
show the same dates.

**Bounds:** `expand` refuses ranges longer than 400 days per call and stops
after 2,000 slots, so a mistaken "every day, 24 times" can't run away. Callers
ask for what they display (Upcoming: 14 days; the edit preview: next 10;
Calendar: the visible range).

**Count semantics:** `count` limits the total slots the *routine* produces from
its first `startDate`. Slots that are skipped or missed still count, as in RFC 5545.

## 5.6 Time zones and DST

### 5.6.1 Civil first, instant last

A slot is `(civil date, local time)`. It becomes an instant only through
`zone.resolve(date, time, zone, 'compatible')`:

| Situation | Rule (Temporal's `compatible` disambiguation) | Example (America/New_York) |
|---|---|---|
| Normal | The unique instant | 12/1 10:00 → 15:00Z |
| **Gap** (spring forward: the local time doesn't exist) | Shift **forward** by the gap length | 3/8/2026 02:30 → **03:30 EDT** |
| **Overlap** (fall back: the local time happens twice) | The **earlier** instant | 11/1/2026 01:30 → **01:30 EDT** (not EST) |

> **Found during the audit:** Specular's `instantIn()` (which this project
> would otherwise copy) resolves a gap time *backward* in New York (02:30 →
> 1:30 EST) but *forward* in London (01:30 → 2:30 BST) and at Lord Howe
> (02:15 → 2:45). The direction depends on the sign of the UTC offset. Overlaps
> resolve consistently (earlier). The port in `zone.ts` detects gaps
> explicitly: round-trip the result back to civil, and if it differs, take the
> later candidate. It's covered by the DST test matrix (§5.14).

Occurrence keys use the **civil** slot, so a fall-back night can never produce
two keys for "01:30", and a gap night still produces exactly one occurrence.

### 5.6.2 Floating against fixed

| Mode | Use for | Behaviour when you travel (`owner.current_tz` changes) |
|---|---|---|
| **Floating** (`tz = null`, the default) | Personal rhythms: messages at 10/22, morning email, chores | Follows you: 10:00 is 10:00 wherever you are |
| **Fixed** (`tz = 'America/New_York'`) | Things tied to a place or other people: a weekly NY call, a payment cutoff | Keeps its real instant: the 10:00 ET call shows at 15:00 in London |

- Materialised rows store their resolved instants and the zone used, so
  **history never shifts** when you travel.
- When `current_tz` changes, the materialiser re-resolves **only future,
  untouched, floating** occurrences that already have rows (the next few
  hours' worth), and logs the change.
- The browser reports its zone on every page load. A mismatch with
  `current_tz` shows a banner: *"You seem to be in London (GMT). Switch your
  current time zone? Routines that follow you will move to local time."* It
  is never switched silently, because a VPN or a laptop setting can be wrong.

### 5.6.3 Windows across DST

- Window lengths given in **minutes** are *elapsed* time (a 3-hour window is
  3 real hours on a fall-back night).
- Windows given as boundaries (*until the next slot*, *until the end of the
  logical day*, *the week*) are *civil* boundaries, each resolved with `compatible`.

## 5.7 Materialisation lifecycle

```
                    (computed, no row)
                  ┌──────────────────────┐
  rule + date ──▶ │  virtual occurrence  │── you act on it early (complete, skip, move, edit)
                  └──────────┬───────────┘                         │
       window_start − lead   │ materialiser job                    │ materialise first
                             ▼                                     ▼
                  ┌──────────────────────┐   complete   ┌──────────────┐
                  │  open (row exists)   │─────────────▶│ done         │
                  │  status 'open'       │──── skip ───▶│ skipped      │
                  └──────────┬───────────┘              └──────────────┘
                 window_end passes, still open
                             ▼
               missed policy decides (§5.10):
                 expire     → missed (terminal, kept for history)
                 carry_one  → stays open until the next one opens, then merges into it
                 carry_each → stays open and overdue; the next one opens beside it
                 ask        → stays open + a suggestion "Missed: … Do it, skip, or move?"
```

**The job** (`jobs/materialize.ts`, every minute, under
`pg_try_advisory_lock('materialize')`):

1. For each active routine: `expand` from its `materialized_through` (or now −
   catch-up limit) to **now + lead** (default lead: 6 h, so later-today items
   exist before they're needed and reminders can be scheduled).
2. For each slot: compute its window, then `INSERT … ON CONFLICT (routine_id,
   occurrence_key) DO NOTHING`, copying the template (checklist, tags,
   people, location, custom fields) and scheduling its reminders. Insert and
   watermark update share one transaction per routine.
3. Advance `materialized_through`.
4. Apply missed policies to rows whose `window_end < now()` (one UPDATE per policy, `RETURNING` for logging).
5. Record `job_runs(job='materialize', run_key=<minute>)`.

**Idempotent by construction.** Re-running the same minute inserts nothing,
because the keys conflict, and finds no rows to transition, because they're
already terminal. Verified at the schema level (04 §4.9), and covered by a
job test that runs the job twice.

**Downtime catch-up.** After an outage, step 1 starts at the watermark, but
never more than **31 days** back (configurable). Expired slots in the gap are
inserted directly as `missed` (for honest history) **without** notifications.
Reminders whose time passed more than 2 h ago are marked `stale`, never sent
late (02 NOT-4). Slots older than the limit are recorded as one log line, not rows.

**On-touch materialisation.** Completing tonight's 10 PM check at 6 PM, or
skipping next Tuesday's chore, first upserts that occurrence (same key, same
template), then applies the action. The job later finds it already there.

## 5.8 Windows: defaults and presets

| Rule shape | `window_start` | `window_end` (default) |
|---|---|---|
| Timed slot | slot − `windowBeforeMin` (default 0) | slot + `windowAfterMin` if set; **else the next slot's start that logical day; else the end of the logical day** |
| Untimed, `day` | logical-day start of that date | logical-day end |
| Untimed, `week` | the period start (by `week_start`) | the period end |
| Untimed, `month` | the 1st, at rollover | the last day's logical end |
| Untimed, `flex` | date − `windowBeforeDays` | date + `windowAfterDays` + 1 logical day |
| After completion | the due date's logical start | open-ended (no window end; see §5.11) |
| Quota | the period start | the period end |

`deadlineDays` (bills) sets the occurrence's **deadline** (`deadline_date`)
separately from its window. *Rent: appears on the 1st, deadline the 5th.*
That deadline drives overdue status and reminders under `carry_each`.

**Completing early:** allowed at any time for a virtual or open occurrence
(*"Do now"*). An early completion is **on time** for its own slot, and it
doesn't consume the next slot.

**Completing late:** allowed while the row is open (`carry_*`, `ask`). Under
`expire`, a missed occurrence can still be marked done from history (*"I did
do it"*). That changes its status to `done` with `completed_at` = now and a
`late` flag in the activity log. Adherence counts it as done late.

## 5.9 The logical day

Specular's *End my day* showed that midnight is the wrong boundary for real
life. Here:

- **`owner.day_rollover`** (default 04:00): the logical day D runs from D
  04:00 to D+1 04:00 local. Today, *Done today*, untimed windows and day
  grouping all use it.
- A 10 PM slot's default window runs to the end of the logical day (04:00),
  so ticking *Evening messages* at 00:30 is **on time**.
- **End my day** (optional, TOD-6) turns the logical day over early. **Undo**
  turns it back, as in Specular. Not pressing it changes nothing: the
  rollover hour does it on its own.
- Deadlines are calendar times (23:59:59 local), not logical-day boundaries,
  because "by Friday" means Friday.

## 5.10 Missed-occurrence policies

Chosen per routine. Presets pick a sensible one (02 ROU-6).

| Policy | When the window closes undone | Visible afterwards | Use for | Preset |
|---|---|---|---|---|
| **expire** *(default)* | → `missed` (terminal). The next occurrence appears on its own schedule. | Only in the routine's history and Archive. **Never in Today.** | Communication checks, email, daily habits: anything where yesterday's is irrelevant today | Communication check, Habit |
| **carry_one** | Stays open. When the **next** occurrence materialises, the older one becomes `missed` with `carried_into_id` → the new one, and the new one's `missed_count` = old + 1. **Never more than one open.** | One item: *"Water plants · overdue since Tue · 2 missed"* | Chores and maintenance where doing it once catches you up | Chore |
| **carry_each** | Stays open and **overdue** (deadline-driven). The next opens **beside** it. Each must be completed or skipped individually. If `carry_cap` is exceeded, an **ask** suggestion appears (*"4 rent payments open — something wrong?"*). | Each one, with its own deadline | Payments, deliveries, obligations where each instance matters | Bill / payment |
| **ask** | Stays open, and a suggestion appears in the Inbox: **Do it now** / **Skip** / **Move to…** | The open item + the suggestion | Anything you want to decide each time | Custom |

**Notifications under each policy:** a reminder fires at most once per
occurrence. `expire` never notifies about a miss. `carry_one` notifies once
when it first becomes overdue. `carry_each` notifies on the deadline, and
again only if you set a follow-up. Overdue items are never re-nagged on a
timer (02 NOT-5).

**Analytics:** adherence = done ÷ (done + missed) over the period. `skipped`
and paused periods are **excluded**, so skipping is a legitimate choice, not
a failure. Under `carry_one`, the merged-away rows count as missed. Done late
counts as done, and is shown separately.

## 5.11 Completion-based and quota routines

**After completion** (*"Replace HVAC filter 90 days after the last one"*):

- There is at most **one open occurrence** at a time. Key `n:<sequence>`.
- When occurrence *n* is completed at instant *c*, occurrence *n+1* is
  materialised immediately, with due date = civil(*c* in its zone) +
  interval, and time `at` if set.
- Skipping *n* counts from the skip time, so the next falls one interval
  after you decided to skip.
- Its window opens at the due date's logical start and **doesn't close**.
  Allowed policies are `carry_one` (shows as overdue after the due date) or
  `ask`. `expire` and `carry_each` are rejected by validation, because a
  maintenance task you missed is still a maintenance task to do.
- *"From due date"* versus *"from completion"*: a rule option
  `anchor: 'completion' | 'due'` (Todoist's "every!"). With `due`, a late
  completion still schedules from the original due date, never into the past
  (the next due is the first date after today, as Specular's repeat already does).

**Quota** (*"Gym 3× a week"*, *"Call a friend 2× a month"*):

- Each period (by `week_start`) has exactly one **open** occurrence:
  `q:<period start>:<k>`, titled *"Gym · 1 of 3 this week"*.
- Completing it inserts it as done and opens `k+1`, until the target is
  reached. Then nothing is open until the next period.
- At the period's end, a remaining open occurrence follows the policy
  (default `expire` → missed). Analytics shows *2 of 3*, not a failure flag.
- An optional `preferred_days` hint feeds Plan my day, never the schedule.

## 5.12 Editing: this occurrence, this and future, all

The prompt appears only when the edit touches schedule or template fields.
Plain field edits on one occurrence (notes, checklist ticks) need no prompt.

| Scope | What changes | Materialised past rows | Materialised future rows |
|---|---|---|---|
| **This occurrence** | Only that row: it's materialised if virtual, then its time, window, title, checklist or notes change. Its **key stays the original slot**, so the rule never regenerates it. | — | — |
| **This and future** (from date D) | The current base version gets `effective_until = D`, and a new base version starts at D. | Untouched (they keep `rule_id` → the old version) | **Untouched** pending rows whose key still exists under the new rule are updated to the new times, template and window. Pending rows whose key **no longer exists** (e.g. the 10 PM slot was removed) are canceled. Rows already done or skipped, and rows you edited individually, are kept. The confirm dialog lists both groups first: *"2 upcoming changed occurrences will be removed. Keep them as one-off tasks instead?"* |
| **All occurrences** | Same as *this and future* from the first **unmaterialised** date. History is never rewritten. Template changes (title, checklist) apply to open rows, not to completed ones. | Untouched | As above |

A **temporary exception** (*"During 12/20–1/2: messages at 12:00 and 20:00
only"*) is an `override` version with `effective_until`. When it ends, the
base rule resumes without any further edit. **Skip one** materialises the
occurrence as `skipped`. **Move one** materialises it with a new
`scheduled_*` and window, keeping its key.

## 5.13 Pause and resume

| Action | Effect |
|---|---|
| **Pause** (routine, group or everything) | `status = 'paused'`, or a `routine_pauses` range if dates are given. Open occurrences with **expire** close as `skipped` (not missed). Carried ones stay open, unless you choose *skip them too*. No new slots materialise in the range. |
| **Resume** | From **today**: slots from the resume date onward. **No backlog** is ever generated for the paused period, and adherence excludes it. |
| **Auto-resume** | `resume_on` date: the materialiser resumes it at that day's rollover and logs it. |
| **Vacation mode** | A global pause range, plus a prompt: *"Pause everything, or only Household and Chores?"* Fixed-zone, carry_each items (bills) are **never** paused by vacation mode without asking, because rent is still due. |

## 5.14 Test strategy

The engine is pure, so nearly everything is tested without a database.

1. **Table-driven unit tests**: one row per edge case in §5.15, with the
   rule, range and expected civil slots or instants.
2. **DST matrix**: every timed-rule test runs in these zones:
   `America/New_York`, `America/Los_Angeles`, `Europe/London`,
   `Asia/Kolkata` (no DST, +05:30), `Australia/Lord_Howe` (**30-minute**
   DST), `Pacific/Apia` (**skipped 12/30/2011 entirely**), `America/Sao_Paulo`
   (DST abolished in 2019), `Pacific/Chatham` (+12:45), and `UTC`. Asserts:
   gap times shift forward, overlap times take the earlier instant, there's
   exactly one occurrence per civil slot, and windows have the right elapsed length.
3. **Property tests** (seeded random rules, ranges and clocks; `fast-check` as
   a dev dependency, or a seeded PRNG):
   - no duplicate keys; keys strictly increasing in expansion order
   - `expand(A ∪ B) = expand(A) ∪ expand(B)` for adjacent ranges (stable chunking)
   - every slot satisfies `matches(rule, date)`; `count` and `endDate` are never exceeded
   - every window satisfies `start < end`, and windows of the same routine don't overlap (timed slots)
   - `toRRule ∘ fromRRule` is the identity for the supported subset
   - `describe(parse(text))` round-trips for the grammar corpus
4. **Clock-driven job tests** against Postgres (the DB suite): run the
   materialiser over a simulated 10 days at minute granularity with a fake
   clock, then assert the exact rows and statuses. Run every step **twice**,
   and assert that nothing changes the second time. Include a 3-day *outage*
   followed by catch-up.
5. **Golden files** for `describe()` (the English summaries), reviewed by eye.

## 5.15 Edge-case catalogue (each one is a test)

| # | Case | Expected |
|---|---|---|
| E1 | Daily at 10:00 and 22:00 | Two independent occurrences per day, each with its own window |
| E2 | The 10:00 window ends at 13:00, undone, policy `expire` | 13:00 → missed. The 22:00 one is unaffected. Today shows neither after 13:00 until 22:00. |
| E3 | Evening slot completed at 00:30 | On time (window runs to the 04:00 rollover) |
| E4 | Server down Sat–Mon, `expire` | Missed rows for the gap, no notifications, today's slots open normally |
| E5 | Monthly on the 31st, `clamp` | 1/31, 2/28 (2/29 in leap years), 3/31, 4/30 |
| E6 | Monthly on the 31st, `skip` | Only 31-day months |
| E7 | Yearly on 2/29 (a birthday) | 2/28 in common years (clamp); `skip` gives leap years only |
| E8 | Last weekday of the month | `byWeekday=MO..FR, bySetPos=-1` → e.g. 1/30/2026 (Fri), 5/29/2026 (Fri) |
| E9 | 2nd Tuesday monthly | `byWeekday=2TU` |
| E10 | Every other week, Mon and Thu, `week_start` = Sunday vs Monday | Parity anchored to `startDate`'s week, per WKST. Both results are tested. |
| E11 | Weekly on Tue, 2:30 AM, NY, on 3/10/2026 (no DST gap; the gap is Sun 3/8) | 02:30 EDT as normal |
| E12 | Daily at 02:30 NY across 3/8/2026 | 3/8 → 03:30 EDT (gap); 3/9 → 02:30 EDT |
| E13 | Daily at 01:30 NY across 11/1/2026 | One occurrence on 11/1, at 01:30 **EDT** |
| E14 | Lord Howe daily at 02:15 on 10/4/2026 | Shifts forward 30 min → 02:45 |
| E15 | Apia daily rule spanning 12/30/2011 | No slot on 12/30/2011 (the day doesn't exist); no crash |
| E16 | Floating 10:00 rule; owner switches NY → London at 08:00 London time | Today's 10:00 London slot re-resolves (it was untouched and future). History stays in ET. |
| E17 | Fixed NY 10:00 call while owner is in London | Shows 15:00 London; instant unchanged |
| E18 | "This and future" removes the 22:00 slot; 22:00 tonight already materialised and untouched | Canceled, after the confirm dialog offers to keep it as a one-off |
| E19 | "This and future" changes 22:00 → 21:00; tonight's 22:00 is done | Done row kept as is; from tomorrow, 21:00 |
| E20 | Moved one occurrence (Tue 10:00 → Tue 15:00), then the rule changes the time to 11:00 | The moved row keeps 15:00 (individually edited), and other days get 11:00 |
| E21 | Override 12/20–1/2 with different times | Override slots in range; base resumes 1/2 |
| E22 | Override plus a pause overlapping it | Pause wins (no slots) |
| E23 | Pause 12/1–12/7 with open `expire` occurrences | Those close as skipped. No slots in range, and no backlog after. |
| E24 | `carry_one` chore missed twice | One open row with `missed_count = 2`; two missed rows chained by `carried_into_id` |
| E25 | `carry_each` rent unpaid for Dec and Jan | Two open rows, each overdue against its own deadline |
| E26 | After completion every 90 days; done 20 days late | Next due = completion + 90 days (anchor `completion`) |
| E27 | Same with anchor `due` | Next due = previous due + 90 days, or the first after today if that's past |
| E28 | Quota 3/week; done Mon, Mon, Tue | Week complete after the third. No open item until next week. |
| E29 | Quota period ends with 2/3 | The open one → missed (policy `expire`). Analytics shows 2 of 3. |
| E30 | `count = 10`, 3 skipped | The 10th slot is the last (skips count) |
| E31 | `endDate` mid-period with `bySetPos` | The set is computed for the full period, then filtered by `endDate` |
| E32 | Complete tomorrow's occurrence today ("Do now") | Materialised + done. The job later inserts nothing. Tomorrow's adherence counts it as on time. |
| E33 | Two devices complete the same occurrence simultaneously | Both upsert the same key. One `UPDATE … WHERE version = n` wins, and the other gets "already done". |
| E34 | Materialiser runs on two instances at once | The advisory lock admits one. Even without it, `ON CONFLICT` keeps one row per key. |
| E35 | A routine created at 23:00 for "daily at 22:00" with `startDate` today | Today's 22:00 slot is in the past → not created (configurable: *start tomorrow* is the default) |
| E36 | `day_rollover` changed from 04:00 to 02:00 | Applies from the next logical day. Existing rows keep their stored windows. |
| E37 | A routine with an occurrence the user deleted (soft delete) | The key is still taken, so the materialiser never re-creates it. Restore brings it back. |
| E38 | Birthday on 2/29 for a person whose birth year is unknown | Stored with year 1904 (a leap year). Clamp gives 2/28 in common years. |

## 5.16 Natural-language grammar (recurrence part)

The parser is rule-based (instant, free, offline; the same approach as
Specular's `tasks/parse.ts`). It recognises these and leaves everything else
in the title:

```
every day | daily | every weekday | weekdays | every weekend
every <n> days|weeks|months|years
every other <unit|weekday>
every <weekday>[, <weekday>…] [and <weekday>]
every <ordinal> <weekday> [of the month]           (first|second|…|last)
every month on the <ordinal> | on the last day of the month | monthly on the 15th
every year on <month> <day> | yearly | annually
<n> times a|per week|month                          → quota
<n> days|weeks|months after (done|completion)       → after completion
at <time>[ and <time>…] | morning|noon|evening|night (→ settings-defined times)
from <date> | starting <date> | until <date> | for <n> times
```

The live preview always shows the plain-English summary (`describe`) and the
next three occurrences before saving, so a misparse is visible immediately.

## 5.17 Your routines, as rules

**1. Messages twice a day** (preset *Communication check*):

```json
{ "title": "Check messages", "group": "Communication", "missed_policy": "expire",
  "template": { "checklist": ["Texts", "WhatsApp", "iMessage"] },
  "rule": { "mode": "schedule", "freq": "daily", "interval": 1, "start_date": "2026-12-01", "tz": null,
            "times": [ { "at": "10:00", "label": "Morning messages", "window_after_min": 180 },
                       { "at": "22:00", "label": "Evening messages" } ] } }
```
*"Every day at 10 AM (until 1 PM) and 10 PM (until end of day)"*. The evening
window runs to the 04:00 rollover by default. Each occurrence's checklist is
independent, and ticking all three completes it (a per-routine option,
on by default for this preset).

**2. Email once a day:** `freq: daily, times: [], untimed_window: day, missed_policy: expire`.
*"Once a day, any time"*

**3. Rent:** `freq: monthly, by_month_day: [1], deadline_days: 4, missed_policy: carry_each, tz: "America/New_York"`, plus a reminder 2 days before the deadline.
*"Monthly on the 1st, due by the 5th"*

**4. HVAC filter:** `mode: after_completion, after_interval: 90, after_unit: day, missed_policy: carry_one`.
*"90 days after last done"*

**5. Gym:** `mode: quota, quota_target: 3, quota_period: week`.
*"3 times a week"*

**6. Trash night:** `freq: weekly, by_weekday: ["TU"], times: [{at: "20:00", window_after_min: 180}], missed_policy: expire`.

**7. Credit card, around the 15th:** `freq: monthly, by_month_day: [15], untimed_window: flex, window_before_days: 5, window_after_days: 5, deadline_days: 5, missed_policy: carry_each`.

**8. Mom's birthday** (generated from People): `freq: yearly` on the birthday,
`preset: anniversary`, plus a linked prep task (*"Buy a gift"*) 7 days before.
