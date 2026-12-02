# Ash Tasks: the recurrence engine

Everything that repeats goes through this one engine: communication checks,
chores, bills, maintenance, habits and goals, birthdays and recurring
projects. A task never repeats by itself. This document is the contract the
implementation and its tests are written against.

## 1. Vocabulary

| Term | Definition |
|---|---|
| **Routine** | The definition (`routines`): title, template, necessity, missed policy, group, what it creates (a task or a project). |
| **Rule version** | A `routine_rules` row: the schedule, valid for `[effective_from, effective_until)`, in a `base` or `override` layer. |
| **Slot** | One point the rule produces: a civil date, plus a local time for timed rules. Pure data, never stored. |
| **Occurrence key** | The slot's permanent identity (§4). |
| **Window** | `[window_start, window_end)`: the instants during which the occurrence is on time. |
| **Measure** | How an occurrence completes: `check`, `count`, `duration` (minutes) or `quantity` (with a unit), toward `target_amount`. |
| **Materialise** | Insert the occurrence as a `tasks` row (`kind='occurrence'`). Idempotent. |
| **Logical day** | `[rollover, next rollover)` in the user's current zone. Default rollover 04:00. |
| **Floating / fixed** | `tz = null` follows the user's current zone. An IANA `tz` pins the rule to that zone. |

## 2. Shape of the code

Pure TypeScript in `shared/`, with no I/O. It runs on the server (jobs,
API), and in the browser for quick-add previews, the routine editor's live
preview, and offline display of upcoming occurrences.

```
shared/time/        civil.ts (date arithmetic on 'YYYY-MM-DD'), zone.ts (DST-safe resolve), logicalday.ts
shared/recurrence/  rule.ts (RuleSpec, zod, policies), expand.ts (slots and keys), window.ts, next.ts (after completion),
                    plan.ts (slots + windows), agenda.ts (rows + what's planned, for a range of days; pauses; the
                    first-run rule), progress.ts, describe.ts (plain English), parse.ts (natural language),
                    rrule.ts (RFC 5545 interop)
server/routines/    load.ts, engine.ts (the materialiser and missed policies), handlers.ts (the ops): the only parts with I/O
client/src/store/   local.ts applies routine ops on the device (as the server does); routines.ts reads the agenda
```

**As built (Phase 2):** the device shows occurrences the server hasn't made
yet with `agenda()`, from the same engine: the server only makes rows 6 hours
ahead, so tonight's session at breakfast, Upcoming's two weeks and everything
offline come from the plan. Acting on a planned one makes its row on both sides
with the same key, so a device and the server never disagree about which
occurrence it is.

**Why build it rather than use an RRULE library:** the requirements go beyond
RRULE (labelled slots with windows, completion-based and goal modes, measures,
missed policies, override layers, the logical day), and the JS RRULE libraries
have a history of DST defects. The civil-date core is small. RFC 5545 is
supported at the edges for Google and ICS. `zone.ts` is isolated so it can move
to the Temporal API once Node ships it unflagged.

## 3. The rule model

```ts
type Measure = { measure: 'check' } | { measure: 'count' | 'duration' | 'quantity'; target: number; stretch?: number; unit?: string };

type Rule = Common & Measure & (ScheduleRule | AfterCompletionRule | GoalRule);

interface Common {
  effectiveFrom: CivilDate; effectiveUntil?: CivilDate; layer: 'base' | 'override';
  tz: string | null;                                   // null = floating
}
interface ScheduleRule {                               // "every Tuesday at 8 PM", "daily at 10 and 22"
  mode: 'schedule';
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval: number;   // anchored to startDate
  byWeekday?: WeekdaySpec[]; byMonthDay?: number[]; byMonth?: number[]; bySetPos?: number[];
  startDate: CivilDate; endDate?: CivilDate; count?: number;
  overflow: 'clamp' | 'skip';                          // the 31st in short months, 2/29
  times: { at: 'HH:MM'; label?: string; windowBeforeMin?: number; windowAfterMin?: number }[];  // [] = untimed
  untimedWindow: 'day' | 'week' | 'month' | 'flex'; windowBeforeDays?: number; windowAfterDays?: number;
  deadlineDays?: number;                               // bills: deadline = occurrence date + N
}
interface AfterCompletionRule {                        // "90 days after the last one"
  mode: 'after_completion'; afterInterval: number; afterUnit: 'day' | 'week' | 'month' | 'year';
  afterAnchor: 'completion' | 'due'; at?: 'HH:MM'; startDate: CivilDate;
}
interface GoalRule {                                   // "3× a week", "150 min a week", "20 pages a day"
  mode: 'goal'; goalPeriod: 'day' | 'week' | 'month'; preferredDays?: Weekday[];
  startDate: CivilDate; endDate?: CivilDate;
}
```

**As built:** one flat `RuleSpec` (shared/recurrence/rule.ts), validated by zod
and stored whole as `routine_rules.spec` (jsonb), with the mode's fields set and
the others null. Times are `{ at, label?, before?, after? }` in minutes, and
`graceMin` (minutes after the window closes before the missed policy applies;
done then counts as late) sits on the rule. A version's range is `[effectiveFrom,
effectiveUntil)` on the row, not in the spec.

There's deliberately no hourly frequency. "Every 4 hours" is explicit times
(`08:00, 12:00, 16:00, 20:00`), which reads clearly, handles DST correctly and
can be labelled.

## 4. Occurrence keys

The key is the slot's original identity, and it never changes, even if that
occurrence is moved. `UNIQUE (routine_id, occurrence_key)` makes
materialisation idempotent.

| Mode | Key | Example |
|---|---|---|
| Schedule, timed | local wall-clock of the slot | `2026-12-01T22:00` |
| Schedule, untimed | the period's first date | `2026-12-01` |
| After completion | sequence number | `n:17` |
| Goal | the period's first date (by your week start) | `g:2026-11-30` |

## 5. Expansion: `expand(versions, pauses, [from, to)) → Slot[]`

It works entirely on civil dates; zones only enter in §6.

```
for each civil date d in [from, to):
  v ← the override covering d, else the base covering d
  skip if no v, d < v.startDate, d > v.endDate, or d is inside a pause (routine, group or global)
  if matches(v, d): emit a slot per v.times entry (or one untimed slot)
stop after `count` slots (counted from the first startDate; skipped and missed ones count, as in RFC 5545)
```

`matches(v, d)` follows **RFC 5545 semantics** for the supported subset, so
RRULE import and export round-trip:

| freq | Period | Interval anchor | Expansion and filtering |
|---|---|---|---|
| daily | the day | days since `startDate` ≡ 0 (mod interval) | `byWeekday` / `byMonthDay` / `byMonth` filter |
| weekly | the week starting on your `week_start` (WKST) | weeks between period starts ≡ 0 | `byWeekday` expands (default: `startDate`'s weekday) |
| monthly | the month | months since `startDate` ≡ 0 | `byMonthDay` and/or ordinal `byWeekday` (`2TU`, `-1FR`) expand |
| yearly | the year | years ≡ 0 | `byMonth` + `byMonthDay` / `byWeekday` expand |

`bySetPos` picks from each period's sorted candidates (*last weekday of the
month* = `byWeekday=MO..FR, bySetPos=-1`).

**Overflow** (the default is clamp, which matches what people mean; RFC 5545 skips):

| Rule | `clamp` (default) | `skip` |
|---|---|---|
| Monthly on the 31st | Feb 28/29, Apr 30… | only 31-day months |
| Yearly on 2/29 | 2/28 in common years | leap years only |

Exported to RRULE as `BYMONTHDAY=28,…,N;BYSETPOS=-1` (31 → `BYMONTHDAY=-1`).

**Bounds:** a single call covers at most 400 days and returns at most 2,000
slots. Callers ask only for what they show.

## 6. Time zones and DST

A slot becomes an instant only through `zone.resolve(date, time, zone)`, with
the Temporal-style **compatible** rule:

| Situation | Rule | Example (New York) |
|---|---|---|
| Normal | the unique instant | 12/1 10:00 → 15:00Z |
| **Gap** (the time doesn't exist) | shift **forward** by the gap | 3/8/2026 02:30 → **03:30 EDT** |
| **Overlap** (the time happens twice) | the **earlier** instant | 11/1/2026 01:30 → **01:30 EDT** |

> Specular's `instantIn()` resolves gaps backward in New York (02:30 → 1:30 EST)
> but forward in London and at Lord Howe: the direction depends on the sign of
> the UTC offset. `zone.ts` detects gaps explicitly instead (it round-trips the
> result to civil, and takes the later candidate if it differs).

Keys use the civil slot, so a fall-back night can't make two "01:30" keys.

**Floating** (the default; messages at 10/22, email, chores) follows you when
you travel. **Fixed** (a New York call, a payment cutoff) keeps its real
instant. Materialised rows store their resolved instants, so history never
shifts. When your current zone changes, only future, untouched, floating rows
are re-resolved. The browser reports its zone, and a mismatch shows a banner
(*"You seem to be in London. Switch?"*). It's never switched silently.

Window lengths in **minutes** are elapsed time. Boundaries (*next slot*, *end of
logical day*, *the week*) are civil, and each is resolved with the compatible rule.

## 7. Windows

| Rule shape | `window_start` | `window_end` (default) |
|---|---|---|
| Timed slot | slot − `windowBeforeMin` (0) | slot + `windowAfterMin` if set, else the next slot that day, else the end of the logical day |
| Untimed `day` / `week` / `month` | the logical start of the period | the logical end of the period |
| Untimed `flex` | date − before days | date + after days + 1 logical day |
| After completion | the due date's logical start | open-ended |
| Goal | the period's logical start | the period's logical end |

`deadlineDays` sets an occurrence **deadline** separately from its window (rent
appears on the 1st and is due on the 5th). An occurrence's **available from** is
its window start, unless the template says otherwise.

**Early** completion ("Do now") is allowed at any time and is on time for its
own slot. **Late** completion is allowed while open (*carry_*, *ask*). Under
*expire*, a missed occurrence can still be marked done from history (*"I did do
it"*), which counts as done late.

## 8. The logical day

Rollover defaults to **04:00** (your decision). Today, *Done today*, untimed
windows and day grouping all use `[D 04:00, D+1 04:00)`. A 10 PM slot's default
window runs to 04:00, so ticking *Evening messages* at 00:30 is on time. **End
of day** (product.md §12) can turn the day over early, with Undo. Deadlines
stay calendar times (23:59:59 local): "by Friday" means Friday.

Anything **recorded** and then compared with today is dated the same way
(R44): when something was finished, handed off, reviewed or last touched, and
when a notification was sent. So a project's quiet days, an area's next
review, *Waiting N days*, Insights' weeks and the weekly summary all agree
with Today. What's **on the calendar** keeps its calendar date: appointments,
routine windows, scheduled and due dates (ARCHITECTURE D95).

## 9. Measures and goals

**Measured occurrences** (any mode). `progress_amount` is the sum of
`progress_entries`:

| Measure | How progress arrives | Done when |
|---|---|---|
| `check` | ticking it (or its checklist, when "all ticks complete it" is on) | ticked |
| `count` | ＋1 taps (each a progress entry) | count ≥ target |
| `duration` | timer time on the occurrence (as entries with `source='timer'`) plus typed minutes | minutes ≥ target |
| `quantity` | typed amounts in `unit` ("+250 ml", "+12 pages") | amount ≥ target |

Reaching the target completes the occurrence automatically; reaching the
**stretch** shows a quiet ✓✓. A negative entry corrects a mistake, and dropping
below the target reopens the occurrence. When the window closes short of the
target, the missed policy applies, but **partial progress is kept** and shown
("20 of 30 min").

**Goals** (`mode='goal'`) create one occurrence per period (`g:<period start>`)
titled with its progress: *Exercise · 1 of 3 this week*, *Reading · 95 of 150
min this week*. Preferred days feed Plan my day and the Today lane (*Could
do*), never the schedule. At the period's end, a short goal follows the policy
(default `expire` → missed, with its partial progress kept). The next period's
occurrence opens at the rollover.

## 10. Recurring projects

**Built in Phase 5** (`server/routines/engine.ts` `spawnProject`,
`server/projects/instantiate.ts`, `shared/templates/plan.ts`). A routine with
`creates='project'` and a project `template_id`: when an occurrence
materialises (`insertOccurrence`, by the job or by acting on a planned one),
the engine also makes the template's project inside the same transaction:

- **Its period:** the project starts on the occurrence's date and runs to
  the day before the next occurrence (for *after completion*, to the end of the
  occurrence's window). That is its deadline unless the template sets its own.
- **Variables** come from the occurrence: `{{date}}`, `{{month}}`
  ("December"), `{{year}}`, `{{quarter}}`, `{{period_start}}`,
  `{{period_end}}`, and the template's own with their defaults.
- **Dates** in the template are relative to the start or the deadline ("2
  days after the start", "3 days before the deadline"), months first, so month
  ends and clock changes come out right.
- The occurrence's `spawned_project_id` points at the project, and the project
  records the template **version** it came from. Editing the template changes
  only projects made later.
- **Done:** finishing the project finishes the occurrence in the same step. Done
  by hand with steps still open asks first (E44).
- **Idempotent:** the occurrence key is unique, and every row of the project
  has a key derived from the occurrence's (`derivedKey`), so a re-run, two job
  runs at once or a device acting on it can't make a second project.
  Dependencies stay inside their own project.
- **Missed policies** for projects (`PROJECT_POLICIES`): *ask* (the default),
  *carry each* (with an optional `carry_cap`), *shift* and *expire* (which
  archives the unfinished project whole, restorable). *Keep the latest* is
  refused: it would close one month's project into the next.
- `test/phase5.test.ts` (recurring projects, the ask policy) covers E43 and
  E44's rules, after completion, overlapping windows and each policy.

## 11. Materialisation lifecycle

```
 rule + date ─▶ virtual (computed, no row) ── act on it early ──▶ materialise first
                    │ job: window_start − lead
                    ▼
              open (row exists) ── complete / target reached ─▶ done
                    │            ── skip ─────────────────────▶ skipped
                    ▼ window_end passes
              missed policy:  expire     → missed (terminal, kept for history)
                              carry_one  → stays open until the next opens, then merges into it
                              carry_each → stays open and overdue; the next opens beside it
                              shift      → stays open; nothing new opens until it's done, then
                                           the schedule restarts from the day it was done
```

**The job** runs every minute under an advisory lock:

1. For each active routine, expand from the watermark (or at most 31 days
   back) to *now + 6 h lead*.
2. `INSERT … ON CONFLICT (routine_id, occurrence_key) DO NOTHING`. This copies
   the template (checklist, tags, people, location, custom fields, measure,
   channel), spawns a project if the routine creates one, and schedules
   reminders, all in one transaction per routine, which also advances the watermark.
3. Apply missed policies to rows whose `window_end < now()`.
4. Record `job_runs(job, minute)`.

**Idempotent by construction:** re-running a minute inserts nothing and
transitions nothing. **Downtime catch-up:** expired slots in the gap are
recorded as missed, with no notifications. Reminders more than 2 h late are
marked stale and never sent. **On-touch:** acting on a future occurrence
upserts it first (same key), then applies the action.

## 12. Missed policies

| Policy | When the window closes undone | Afterwards | For | Presets |
|---|---|---|---|---|
| **expire** (default) | → `missed` | History only. **Never in Today.** | Message and email checks, habits, goals | Communication, Habit/goal |
| **carry_one** | Stays open. When the next opens, the old one becomes missed (`carried_into_id`) and the new one carries `missed_count + 1`. **Never more than one open.** | *"Water plants · overdue since Tue · 2 missed"* | Chores, maintenance | Chore, Maintenance |
| **carry_each** | Stays open and overdue against its own deadline. The next opens beside it. Past `carry_cap` (optional, 1–50), you're asked about the oldest. | Each one | Payments, obligations | Bill |
| **shift** | Stays open, and nothing new opens while it's overdue. Done late, the schedule restarts from that day ("every 3 days" counts from when you did it); nothing in between is ever recorded as missed. | The one item | Deep cleans, haircuts | — |
| **ask** (Phase 5) | Stays open, untouched, and you're asked (Inbox and the weekly review): **Keep it** (on a new day if you like) · **Done** · **Skip** · **Cancel**; for a project, keep going, finish it or archive it. Keeping it records `decided_at`, so it isn't asked again for that time. | The item; the next still comes on schedule | Your choice per routine | Recurring project |

In the app these read **Expire**, **Keep the latest** (`carry_one`), **Carry
each forward** (`carry_each`) and **Shift the schedule** (`shift`), each with a
one-line explanation in the editor, and **Ask me** (`ask`). Questions are
derived from the data (`shared/recurrence/ask.ts`): an *ask* occurrence whose
window ended undone and isn't decided, or the oldest past a `carry_cap`.
There is no questions table, so they show on every device and go once
answered.

A reminder fires at most once per occurrence. *expire* never notifies about a
miss. Overdue notifies once. **Adherence** = done ÷ (done + missed); skipped and
paused periods are excluded, partial progress is shown, and done late counts
as done.

## 13. Editing, pausing, exceptions

| Scope | Effect | Past rows | Future materialised rows |
|---|---|---|---|
| **This occurrence** | Only that row (materialised first). The key stays the original slot. | — | — |
| **This and future** from D | Close the base version at D; open a new one | Untouched (`rule_id` → the old version) | Untouched pending rows whose key still exists are updated. Pending rows whose key disappears are cancelled (the op can keep them as one-off tasks instead; the editor doesn't offer that yet). Done, skipped and individually edited rows are kept. |
| **All** | Same, from today (the editor's default; any later date can be chosen) | Untouched | As above |

The watermark only ever moves back for a schedule change (to the later of now
and the start of D), so slots before D that weren't made yet still come in the
usual way; restarting an ended routine jumps it forward (no backlog).

- **Temporary exception** (*"12/20–1/2: messages at 12 and 8 only"*): an
  `override` version with an end date. The base resumes by itself.
- **Pause** (a routine, group or everything; open-ended or a date range):
  open *expire* occurrences close as skipped. No slots in the range, **no
  backlog** on resume, adherence excludes the range. **Away Mode** (vacation
  mode) pauses everything for the dates except the routines you keep going;
  bills are ticked to keep going by default. "None on these days" in the
  exception dialog is a pause for that range.

## 14. Test strategy

1. **Table-driven unit tests**: one per edge case in §15.
2. **A DST matrix** across nine zones: America/New_York, America/Los_Angeles,
   Europe/London, Asia/Kolkata (+05:30, no DST), Australia/Lord_Howe (30-min
   DST), Pacific/Apia (skipped 12/30/2011), America/Sao_Paulo (DST abolished
   2019), Pacific/Chatham (+12:45), UTC. Checks: gaps forward, overlaps
   earlier, one occurrence per civil slot, correct window lengths.
3. **Property tests** (`fast-check`, fixed seed, 10,000 cases): no duplicate
   keys, adjacent ranges compose, every slot matches its rule, `count` and
   `endDate` are respected, windows are well-formed and don't overlap per
   routine, RRULE round-trips, and `describe(parse(text))` round-trips.
4. **Clock-driven job tests** on Postgres: 10 simulated days at minute
   granularity, each step run twice (no change the second time), and a 3-day
   outage followed by catch-up.
5. **Golden files** for `describe()`.

## 15. Edge-case catalogue (each one is a test)

| # | Case | Expected |
|---|---|---|
| E1 | Daily at 10:00 and 22:00 | Two independent occurrences, each with its own window |
| E2 | 10:00 window ends 13:00, undone, *expire* | Missed at 13:00. 22:00 is unaffected. Today shows neither between. |
| E3 | Evening slot ticked at 00:30 | On time (window to the 04:00 rollover) |
| E4 | Server down Sat–Mon, *expire* | Missed rows for the gap, no notifications, today normal |
| E5 / E6 | Monthly on the 31st, clamp / skip | 1/31, 2/28 (2/29 leap), 3/31, 4/30 / only 31-day months |
| E7 | Yearly on 2/29, clamp | 2/28 in common years |
| E8 | Last weekday of the month | 1/30/2026 (Fri), 5/29/2026 (Fri) |
| E9 | 2nd Tuesday monthly | `byWeekday=2TU` |
| E10 | Every other week Mon+Thu, week starts Sun against Mon | Parity anchored to `startDate`'s week per WKST; both tested |
| E11 / E12 | Daily 02:30 New York across 3/8/2026 | 3/8 → 03:30 EDT; 3/9 → 02:30 EDT |
| E13 | Daily 01:30 New York on 11/1/2026 | One occurrence, 01:30 **EDT** |
| E14 | Lord Howe daily 02:15 on 10/4/2026 | 02:45 (30-minute gap) |
| E15 | Apia across 12/30/2011 | No slot that day; no crash |
| E16 | Floating 10:00; you move New York → London at 08:00 London time | Today's untouched 10:00 re-resolves to London. History stays in ET. |
| E17 | Fixed New York 10:00 call while you're in London | Shows 15:00; instant unchanged |
| E18 | "This and future" removes 22:00; tonight's is materialised and untouched | Cancelled after the confirm dialog (or kept as a one-off) |
| E19 | "This and future" moves 22:00 → 21:00; tonight's done | Done row kept; 21:00 from tomorrow |
| E20 | One occurrence moved to 15:00, then the rule changes to 11:00 | The moved one keeps 15:00 |
| E21 / E22 | Override 12/20–1/2; a pause overlapping it | Override slots in range; the pause wins where they overlap |
| E23 | Pause with open *expire* occurrences | Closed as skipped; no backlog after |
| E24 | *carry_one* missed twice | One open row with `missed_count = 2`; two missed rows chained |
| E25 | *carry_each* rent unpaid Dec and Jan | Two open rows, each overdue against its own deadline |
| E26 / E27 | After completion every 90 d, done 20 d late; anchor completion / due | Next = completion + 90 / previous due + 90 (or the first after today) |
| E28 | Goal 3/week: ＋1 Mon, Mon, Tue | Done after the third; nothing open until next week |
| E29 | Goal period ends at 2 of 3 | Missed, with progress 2 kept; adherence shows 2 of 3 |
| E30 | `count = 10`, 3 skipped | The 10th slot is the last |
| E31 | `endDate` mid-period with `bySetPos` | The set is computed for the full period, then filtered |
| E32 | Tomorrow's occurrence completed today | Materialised and done; the job later inserts nothing |
| E33 | Two devices complete the same occurrence | Same key upserted; one version-checked update wins; the other sees "already done" |
| E34 | Materialiser on two instances | The advisory lock admits one; `ON CONFLICT` keeps one row regardless |
| E35 | A new routine's first run | A slot whose window is still open when you create it counts (made at 10:30, the 10:00–13:00 session is today's; made at 23:00 for 22:00, tonight's is open until 4 AM); one whose window had closed doesn't. *Changed in Phase 2 from "starts tomorrow", so a routine made mid-session shows that session.* |
| E36 | Rollover changed 04:00 → 02:00 | Applies from the next logical day; stored windows unchanged |
| E37 | An occurrence soft-deleted | The key stays taken, so it's never recreated; restore brings it back |
| E38 | Birthday 2/29, year unknown (stored 1904) | 2/28 in common years |
| E39 | Duration 30 min daily: 20 min timer + 10 typed | Done at 30; entries keep their sources |
| E40 | Quantity 8 glasses: +9, then −2 correction | Done at 9 → reopened at 7 |
| E41 | Duration goal 150 min/week, 95 by Sunday's end | Missed with 95 kept; shown "95 of 150" |
| E42 | Stretch 4 on a goal of 3; 4 done | Completed at 3; ✓✓ at 4; adherence uses the target |
| E43 | Recurring project monthly on the 1st, job runs twice | One project per month (`spawned_project_id`), dates relative to the 1st |
| E44 | Recurring project occurrence completed by hand while tasks remain | Asks whether to complete the project too |
| E45 | Goal week with your week start on Sunday | `g:` keys use Sunday-based periods |

## 16. Natural-language grammar (recurrence part)

```
every day | daily | every weekday | weekdays | every weekend
every <n> days|weeks|months|years | every other <unit|weekday>
every <weekday>[, <weekday>…] [and <weekday>]
every <first|second|…|last> <weekday> [of the month]
every month on the <ordinal> | on the last day of the month
every year on <month> <day> | yearly | annually
<n> times a|per day|week|month [aim for <m>]       → goal, count
<n> min|hours a|per day|week                        → goal or daily duration
<n> <unit> a|per day                                 → quantity ("8 glasses a day")
<n> days|weeks|months after (done|completion)       → after completion
at <time>[ and <time>…] | morning|noon|evening|night (times from Settings)
from <date> | starting <date> | until <date> | for <n> times
```

The live preview always shows the plain-English summary and the next three
occurrences before saving.

## 17. Your routines, as rules

1. **Messages** (a group, preset Communication, *must*, *expire*): **Texts,
   WhatsApp and iMessage are each their own routine** in the group, daily,
   `times: [{10:00 "Morning", after 180}, {22:00 "Evening"}]`. Each platform
   is ticked on its own and has its own history; Today and Communications show
   each session as one card with a tick per platform. *(Changed in Phase 2 from
   one routine with a checklist, so each platform is independently completable
   and its history is its own.)* A check-in never completes a reply: replies are
   ordinary tasks with a channel.
2. **Email** (Communication, channel email): daily, untimed `day` window, *expire*.
3. **Rent** (Bill, *must*, fixed New York): monthly on the 1st, `deadlineDays: 4`, *carry_each*, a reminder 2 days before the deadline.
4. **HVAC filter** (Maintenance): after completion, 90 days, *carry_one*.
5. **Exercise** (Habit/goal, *optional*): goal, week, count 3, stretch 4, preferred Mon/Wed/Fri.
6. **Reading** (Habit/goal, *optional*): daily at 21:00, duration 30.
7. **Water** (Habit/goal, *optional*): daily, untimed, quantity 8 glasses.
8. **Credit card, around the 15th** (Bill): monthly on the 15th, `flex` window ±5 days, deadline +5, *carry_each*.
9. **Monthly finances** (Recurring project): monthly on the 1st, creates a project from *Monthly finances*, *ask*.
10. **Mom's birthday** (Anniversary, from People): yearly, with a *buy a gift* prep 7 days before.
