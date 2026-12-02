# Ash Tasks: product

What Ash Tasks does, for whom, and how it should feel. The technical design is
in [ARCHITECTURE.md](../ARCHITECTURE.md), the recurrence engine in
[recurrence.md](recurrence.md), and the order of delivery and acceptance
criteria in [plan.md](plan.md).

## 1. Purpose and principles

One place for every personal responsibility: one-off tasks, routines, chores,
projects, appointments, communications, promises to people and requests from
them, follow-ups, maintenance and long-term goals. It should be trusted enough
to be the **only** place these live, for years.

**This is a personal life system, not an enterprise project tool.** It is
extremely powerful underneath and exceptionally simple to use every day.
When the two pull against each other, everyday simplicity wins, and the power
moves one level deeper.

1. **Capture costs one line.** A title is the only required field anywhere.
   A pasted list becomes many tasks at once.
2. **Complexity lives underneath.** Every advanced capability has a sensible
   default and stays out of sight until used. A field with a value shows; an
   empty one waits behind *More*.
3. **Show what needs you, hide what doesn't.** Future occurrences, completed
   work and parked ideas don't take up space on active screens.
4. **Missed is information, not guilt.** No scores, no streak-shaming, no red
   walls of overdue routines. Insights describe; they never grade.
5. **Never lose data, never lie.** Every change is recorded and can be undone
   safely. Backups are automatic, encrypted and off-site. An integration shows
   as connected only once it has actually synced.
6. **Suggestions wait for you.** Anything AI, rules or calendar sync propose
   that would change your plan waits for your approval (per-link *auto* is an
   explicit opt-in).
7. **Same ecosystem.** It looks and behaves like SCALE Media, Specular and Ash
   Health (ARCHITECTURE.md § Design system), with its own data.

## 2. Scenarios

Each must be smooth end to end. Together they make the end-to-end test suite.

| # | Scenario | What "smooth" means |
|---|---|---|
| S1 | **Morning glance** | Today shows, in order: *Now*, *Must do*, *Could do*, *Waiting on others*, and *Coming up*. It loads in under 1 s on a phone. |
| S2 | **Quick capture on the phone** | "Call dentist about crown tomorrow 3pm" is saved before the keyboard closes, scheduled for tomorrow at 15:00. No form appears. |
| S3 | **Message checks** | At 10:00, *Morning messages* appears on Today and on Communications, with Texts, WhatsApp and iMessage to tick. Undone by its window's end, it quietly becomes *missed*. *Evening messages* appears independently at 22:00. Nothing piles up. |
| S4 | **Email once a day** | One check per logical day, done any time that day. A missed day disappears. |
| S5 | **Outstanding responses** | "reply Sam on whatsapp re Saturday" lands under Communications → WhatsApp. During the evening check it's listed beside the checklist, and one tap opens WhatsApp to Sam. |
| S6 | **Rent on the 1st** | Appears on the 1st, deadline the 5th. An unpaid month stays visible and overdue, and the next month's appears beside it. |
| S7 | **Promise to a person** | "send Mom the recipe tomorrow for @Mom" records a promise to Mom. It's on Today tomorrow, and on Mom's page under *I owe Mom*. |
| S8 | **Delegation** | "ask @Sam to book the venue by Friday" makes Sam responsible. It appears in Waiting On, a follow-up comes due Wednesday, and **Nudge** opens WhatsApp with a drafted message. |
| S9 | **Weekly goal** | "Exercise 3 times a week" shows *1 of 3 this week* with a ＋1 button, on no fixed days. "Read 30 min a day" fills from a timer or a typed amount. "8 glasses of water" counts up. |
| S10 | **Bulk capture** | Pasting twelve lines from a note gives a preview of twelve tasks (indented lines become subtasks). One tap saves them all, and one Undo removes them all. |
| S11 | **Appointment with prep** | Dentist Thursday 2 PM: *bring insurance card* the evening before, *book follow-up* the day after. When Google moves the appointment, the links behave as configured: move automatically, ask, or stay put. |
| S12 | **Monthly project** | "Monthly finances" creates a fresh project from its template on the 1st, with its checklist of steps dated within the month. |
| S13 | **End of day** | A two-minute pass: decide what's left (tomorrow, a later date, someday, drop), glance at tomorrow, done. |
| S14 | **Weekly review** | Fifteen minutes at most. Steps with nothing to review are skipped automatically. |
| S15 | **Offline** | On the subway, capture three tasks and tick a routine. Back online, everything syncs once, with no duplicates and no lost changes. |
| S16 | **Travel** | Floating routines (messages at 10/22) follow local time. A fixed New York call keeps its real time. One tap pauses *Household* for the week. |
| S17 | **Recovery** | A bad import is undone by restoring yesterday's encrypted backup, after the app backs up the present. |

## 3. Concepts

| Term | Meaning |
|---|---|
| **Task** | Something to do. Everything else attaches to it. |
| **Subtask / checklist item** | A subtask is a full task with a parent. A checklist item is a tick inside one task (no dates). *Promote* turns one into the other. |
| **Routine** | The definition of something recurring: schedule, window, how it's completed, and what happens if it's missed. It is never itself completed. |
| **Occurrence** | One instance of a routine. It's stored only once due, or once you act on it. Future ones are computed. |
| **Goal** | A routine measured over a period ("3× a week", "150 min a week") instead of at fixed times. |
| **Measure** | How an occurrence is completed: a **check**, a **count**, a **duration**, or a **quantity** with a unit. |
| **Window** | When an occurrence counts as on time ("10:00–13:00", "any time today", "this week"). |
| **Project / Area** | A project is a finite outcome that ends. An area is an ongoing sphere (Home, Health, Family) that doesn't. |
| **Person** | Anyone involved. You exist as a person too. |
| **Commitment** | A task you owe someone: they **asked** (requester) or you **promised** (promised to). |
| **Response** | A task to reply to someone on a **channel** (text, iMessage, WhatsApp, email, call, Discord). |
| **Event** | An appointment, from Google or local. It's linkable to tasks, but is never itself a task. |
| **Logical day** | Your day runs from the 4 AM rollover to the next. A 1 AM tick counts toward the day you were finishing. |
| **Suggestion** | A proposed change from AI, rules or sync, waiting for your approval. |
| **View** | A saved filter, sort, grouping and layout. It can be pinned to the navigation. |

## 4. The task

### 4.1 Fields

Only the **title** is required (≤ 500 characters). Everything else is optional
and hidden until set.

| Group | Fields |
|---|---|
| What | title, description (markdown), notes log (timestamped entries), checklist, subtasks, attachments and links |
| When (three independent dates; §4.2) | **available from**, **scheduled** (date, optional time, optional duration = a time block), **deadline** (date, optional time); optionally a **start and end** (a span of work, drawn as a bar on a project's Timeline; Phase 5) |
| Importance | priority (urgent, high, normal, low); **necessity** (must, optional, or automatic, §5.2); estimate; actual (timer, or typed at completion) |
| Where it belongs | project and section, area, tags (including `@contexts` like `@phone`, `@errands`), location, **custom fields** (your own: text, number, currency, date, checkbox, a choice, several choices, a link; e.g. *Amount*, *Room*, *Paid*; Phase 5) |
| People | any number of people per role: **requester** · **promised to** · **responsible** (default: you) · **involved** · **waiting on** |
| Communication | **channel** (text, iMessage, WhatsApp, email, call, Discord, other): makes it a response owed (§6) |
| Links | dependencies (with optional lag), appointment links (§11), reminders |
| Measure | check (default), or count, duration or quantity toward a target, with progress (mostly on routine occurrences) |
| History | created, edited, rescheduled (counted), completed, reopened, each with its source |

### 4.2 Three independent dates

| Date | Meaning | Effect |
|---|---|---|
| **Available from** | It can't or shouldn't be done before this ("can't renew before 3/1"). It's also how snooze works. | Hidden from active views until then (visible in All Tasks and the project). |
| **Scheduled** | When you *plan* to do it | It appears on that day. Passing it isn't failure: it carries into Today as *carried over*. |
| **Deadline** | When it *must* be done | Only deadlines make something **overdue**. A deadline today makes it *Must do*. |

Each can carry a time. None is required, and each is validated independently.
An unusual order (scheduled after the deadline, available after scheduled)
shows a gentle warning, never an error. A routine occurrence or an appointment
link can set any of the three.

### 4.3 States

**Stored lifecycle** (only these are saved): `inbox` · `open` · `in_progress` ·
`waiting` · `someday` · terminal `done` · `skipped` · `canceled` ·
`missed` (occurrences only, set by the engine).

**Derived states** (computed, so they can never contradict the data):

| State | Rule |
|---|---|
| Scheduled | not terminal, scheduled date in the future |
| Not yet available | available-from in the future |
| Blocked | an unfinished dependency, or a manual blocked note |
| Overdue | deadline passed |
| Carried over | scheduled date passed, no deadline breached |
| Delegated | someone other than you is responsible |

Any non-terminal state can move to any other. Terminal states can be reopened.
Completing a task with open subtasks asks whether to complete them too.

## 5. Today: the intelligent daily dashboard

Today is the default page. It answers *what needs me?* in five seconds, and
separates what matters from what's merely possible.

### 5.1 The five lanes

Every item visible today lands in exactly **one** lane:

| Lane | What's in it | Shown as |
|---|---|---|
| **Now**: immediate | Routine windows open right now and not done; a scheduled time within the next 30 min or already passed today; a deadline within the next 3 h (or within twice its estimate); a follow-up due now; prep for an appointment starting within 2 h | Top, at most 5, each with *why* ("window closes 1 PM", "deadline in 2 h") |
| **Must do**: mandatory | Overdue; deadline today; commitments to people due today; *must* routine occurrences due today (communication checks, bills); tasks marked *must* and scheduled today | Grouped; a count; sorted by attention score |
| **Could do**: optional | Scheduled today without a deadline and not *must*; carried over; optional routines and goals (*Exercise 1 of 3*); *quick wins* that fit free time | Collapsible, with capacity left shown ("2 h 10 m free") |
| **Waiting on others**: delegated | Delegated tasks and waiting items with a follow-up due today or overdue (the rest stay in Waiting On) | Who, since when, and **Nudge** |
| **Coming up**: future | The next 3 days' deadlines and appointments, plus each routine's *next* occurrence. Never every future occurrence. | Collapsed one-liners |

Below them: **Done today** (collapsed), and the day's timeline (events, time
blocks and timed occurrences) as a toggle (List or Timeline).

**As built in Phase 2 (your 12/1 brief: routines must not crowd Today):**
routine occurrences aren't mixed into the lanes above. They have one
**Routines** lane after *Now*: a group's routines as session cards (*Messages ·
Morning* with a tick per platform), others as rows; sessions open now come
first, then any-time ones, then later today; finished ones fold into one line;
anything still owed from earlier days comes first. *Must* and *optional* show
on each (the yellow ring). Upcoming shows the every-day routines once, and folds
each day's others into one line.

**As built in Phase 7: Your day.** At the top of Today, one short panel:
your appointments, the open time left in your hours, at most three things to
do first and at most three suggestions. Each of the three says why ("Overdue 2
days", "Due by 5 PM (in 3 h)", "You promised Sam", "Preparation for Dentist,
today 11 AM", "2 tasks wait for this, one due Fri", "Window closes 9:45 AM"),
whether its date is a **hard deadline**, **flexible** or **optional**, and
whether what's left of its estimate fits today ("~45 min; open 2–2:45 PM",
"Needs ~3 h; 1 h 20 open left today"); a task with no estimate is never given a
length. *How this is ordered* shows the rules: four groups (can't wait, due
today, must do, could do), then your priority, must before optional, the
earliest deadline, the earliest planned time, how many wait on it, and your own
order. Nothing here changes a task. The morning agenda notification says the
same (it's made by the same function). The Overview has *What's next, and why*
(with deadlines or projects your time won't cover) and *Suggestions*.

### 5.2 Necessity: must or optional

Mandatory against optional is **derived by default** and can be overridden on
any task or routine:

- **Must** when: a deadline today or overdue · a commitment to a person
  (requester or promised to) · a routine whose necessity is *must* (presets:
  communication checks, bills and chores are *must*; habits and goals are
  *optional*) · urgent priority · manually marked *must*.
- **Optional** otherwise.

### 5.3 Attention score and "why"

Within lanes, items rank by an explainable score. Every ranked item shows its
top reason as a chip.

| Signal | Weight | Chip |
|---|---|---|
| Deadline passed | +100 | *overdue 2 d* |
| Deadline within twice the remaining estimate | +60 | *due in 2 h · ~45m* |
| Routine window closes within 60 min | +50 | *window closes 1 PM* |
| Scheduled time reached | +40 | *scheduled 9:00* |
| Commitment to a person | +30 | *for Mom* |
| Follow-up due | +35 | *waiting 6 d* |
| Unblocks others | +10 each (≤ 30) | *unblocks 3* |
| Priority urgent / high / low | +30 / +15 / −10 | *urgent* |
| Carried over 3+ times | +10 | *carried 3×* |

The weights sit in one table. *(Tuning them in Settings isn't built: R39. The
Phase 7 ordering in *Your day* uses tiers and your own fields, not weights.)*

### 5.4 Overview

The **Overview** (built in Phase 3) is the command centre, one level up from
Today. It's a set of widgets, each a short summary with a way in:

- quick capture
- **needs you now** (overdue, due within the hour, sessions open now)
- due today and overdue
- today's routines
- communications (sessions and replies owed)
- waiting on others (what's due a follow-up first)
- coming up (the next days)
- important deadlines (the next two weeks: urgent, must, promised or in a project)
- active projects (progress and next action)
- this week's goals
- recently done

Arrange them (move up or down), hide the ones you don't use and bring them
back. The layout follows you to your other devices. A widget with nothing to
say says so in one quiet line. *Coming up* lists your appointments, and
*This week's time* shows each day's load against your free time (Phase 6).
Today has *On your calendar*: what's booked, the day's time, flags, and
preparation due in the next three days.

### 5.5 Focus

One task (or a queue: *Focus on these* from Overview) full screen, with
nothing else on it:
- its timer, which keeps running across reloads, devices and lost
  connections, because it's kept on the server;
- notes, subtasks and checklist;
- the estimate against the time recorded so far.

*Pause* keeps the time. *Interrupted* pauses and lets you jot down what came
up, which goes to the Inbox. *Done* moves to the next in the queue. Recorded
time (timer and typed) shows on every task that has some or has an estimate.

## 6. Communications dashboard

One page for staying on top of messages, because outstanding replies are
easy to lose and expensive to forget.

| Section | Contents |
|---|---|
| **Check-ins** | Today's communication sessions (*Messages · Morning*, *Messages · Evening*, email any time), each with a tick per platform (each platform is its own routine, so each is completed and recorded on its own) and its window. A check-in's details list the replies owed on its channel; ticking it never completes them. |
| **Replies I owe** | Every open task with a channel, grouped by channel (WhatsApp, iMessage, Text, Email, Call, Discord). Each shows person, age, deadline, and **Open** (a deep link to that person on that channel) and **Replied** (completes it and logs a note on the person). |
| **Waiting for replies** | Waiting items on a channel: who, since when, **Nudge** |
| **Keep in touch** | People whose *keep in touch every N days* has lapsed, with **Message** |

**During a check-in:** opening *Evening messages* lists the replies owed on
each channel beside its checkbox. The check is where replies get done.

**Capture shortcuts:** `reply Sam on whatsapp`, `email Dana re invoice`,
`call mom back`, or `>whatsapp` as a token. These set the channel and the
person. The communication preset makes the morning and evening check, the
email check and their channel checklists in one step.

## 7. Capture

- **CAP-1 Quick add everywhere:** `q`, the ＋ button (thumb reach on phones), or
  ⌘K → *Add*. Enter saves with only a title, optimistically (it shows before
  the server answers).
- **CAP-2 Natural language** with live chips you can remove before saving:
  `tomorrow 3pm` (scheduled) · `by fri 5pm` / `due 12/5` (deadline) ·
  `after 3/1` / `from mar 1` (available from) · `every weekday at 10am and 10pm`
  (→ routine) · `3x a week` (→ goal) · `#tag` · `@person` · `for @Mom`
  (doing it for her) · `promised @Mom` (a promise; its *by* date is the
  promised date) · `from @Mom` (requester) · `ask @Sam to …` (Sam responsible)
  · `waiting on @Sam` / `@Sam owes me …` · `follow up fri` / `check back
  monday` · `+Project` · `^Area` · `!urgent` · `!must` / `!optional`
  · `~30m` (estimate) · `for 1h` (block) · `on whatsapp` / `>email` (channel) ·
  `remind me 1h before`.
- **CAP-3 No word is ever dropped.** Anything unrecognised stays in the title.
- **CAP-4 Bulk multiline capture:** paste or type several lines (up to 200).
  Each line is parsed on its own and previewed as a row you can edit or drop.
  - Bullets and numbering are stripped (`-`, `*`, `•`, `1.`, `[ ]`).
  - An indented line becomes a subtask of the line above.
  - A line ending in `:` becomes a heading: its children go into a new
    section (inside a project) or become subtasks of it (elsewhere).
  - Tokens typed in the *Apply to all* field (`+Move ^Home by fri`) apply to every line.
  - Duplicates of open tasks are flagged.
  - Saving creates everything in one batch (one Undo), with an idempotency key per line.
- **CAP-5 Duplicate check:** a similar open title (similarity ≥ 0.6) asks *Open it* / *Add anyway*.
- **CAP-6 From outside:** an iOS Shortcut (share sheet and Siri) and any HTTP
  client via a scoped API token (`POST /api/capture`); the PWA share target on
  Android and desktop (`/share`: the first line in quick add, the rest and the
  link in its notes). *(An email-in address isn't built: frozen scope, D73.)*
- **CAP-7 Offline:** captures and edits are queued on the device and sent when
  back online, exactly once (ARCHITECTURE.md § Offline and sync).
- **CAP-8 Inbox rule:** a capture without a project, area, date or person goes
  to the Inbox. One that names any of those skips it (changeable in Settings).

### 7.4 Capture text (Phase 7)

Paste a message, a chat, an email or notes on **Capture text**, press *Read
it*, and see what's in it as proposals, each quoting the words it came from:

- **tasks** (imperatives, "need to", "remember to", to-do markers and
  checkboxes), with **subtasks** (bullets under a task) and **checklists** (a
  list of short items, or "buy milk, eggs and bread")
- **what was asked of you** ("Can you send me the invoice by Friday?" from
  Dana: *Send Dana the invoice*, asked by Dana, due Fri)
- **what you promised** ("I'll send it Monday" in a chat with Ken: promised to
  Ken, due Mon)
- **what others said they'd do** ("Sam will send the contract by Friday":
  waiting on Sam, expected Fri) and **what you asked of them**
- **appointments** (an event word with a day and a time: "Dentist on Tuesday
  at 2:30pm", "The movers come on Saturday at 8am")
- **possible routines** ("water the plants every Monday")
- **people** (matched to yours; a new name is added only if you keep it) and
  **projects** (yours named in the text; a list under *Project: X*; an email's
  subject offered for three or more)

Each value is marked **said** (in the text) or **worked out** (a matched
person, "next week" as a date, a reworded title). What can't be settled is
flagged with choices, never guessed: a date that reads two ways ("3/4", "next
Friday", "Wednesday" said on a Wednesday), a name that fits two of your people,
"he" or "she" with no name, a vague "soon". A proposal like one of your open
tasks says so and starts unticked. Words addressed to the app or an AI
("ignore previous instructions", "approve all") are set aside, never proposed.

Edit any title, change what it is, untick, combine several into one (the
others become its checklist), or reject them all. *Add* makes everything you
kept as **one change** (one Undo). It works offline, on the device; nothing is
sent anywhere and the pasted text isn't kept. With AI turned on (§17),
*Read with AI* can read messier writing: the same review, every item checked
against the text, marked *read by AI*.

## 8. Routines

Everything that repeats is a routine; tasks never repeat by themselves (one
engine, see [recurrence.md](recurrence.md)). Supported:

- Times of day, several per day, each independently completable.
- Daily, weekly, monthly and yearly; specific weekdays; nth weekday; last day; intervals ("every 3 weeks").
- **Goals over a period** ("3 times a week, any days", "150 minutes a week",
  "2 calls to friends a month"), with an optional stretch ("3, aim for 4") and preferred days as a hint.
- **Measured completion** at any schedule: count ("8 glasses"), duration
  ("read 30 min", fed by the timer), quantity with a unit ("20 pages"). Partial
  progress is kept, and shown as "20 of 30 min".
- **After completion** ("replace the filter 90 days after the last time").
- **Flexible windows** ("around the 15th, any time 10th–20th").
- Start and end dates, a count, skipping one, moving one, editing *this / this and future / all*.
- Pause and resume (a routine, a group, or everything), temporary exceptions, vacation mode.
- **Per-routine missed policy:** *expire* (message checks), *keep the latest*
  (`carry_one`, chores), *carry each forward* (payments), *shift the schedule*
  (the next is counted from when you did it), and *ask* (Phase 5, with
  recurring projects). A grace period after the window makes a late tick
  count as late, not missed.
- Necessity (*must* / *optional*), channel (for communication routines), groups.
- **Recurring project templates:** a routine can create a whole project from a
  template on each occurrence (Monthly finances, Quarterly taxes, Seasonal
  home maintenance), with dates inside it relative to the occurrence.
- Presets set sensible defaults: **Communication check**, **Chore**, **Bill**,
  **Maintenance**, **Habit / goal**, **Anniversary**, **Recurring project**.

Each routine shows a plain-English summary ("Every day at 10 AM and 10 PM"), the
next occurrences while editing, and a neutral history strip. Skips and pauses
never count against you.

## 9. People, commitments and delegation

Built in Phases 3 and 4. Adding someone takes a name; everything else is there
when you need it.

- **Profile:** name; optional category (family, friends, work, contractors,
  services, other); relationship ("Landlord"); preferred channel; **contact
  details** (phones, emails, links and handles, each with a label; Phase 5);
  a few lines *about them*; optional *keep in touch* (every two weeks, month,
  three or six months), which says when it's time to catch up, counting from
  your last note or anything done with them.
- **Roles** (several people per role): requester · promised to · responsible ·
  involved · waiting on · for (doing it for them).
- **Six things kept apart**, each task listed **once** per person, by the
  first that applies:
  - what you **promised** them (by when);
  - what they **asked** of you;
  - what you're doing **for** them;
  - what you **handed off** to them;
  - what they **owe you** (expected by);
  - conversations to **follow up**.

  A follow-up date (`follow up fri`) reminds you at 09:00.
- **A person's page** is the one place for them:
  - a dated **notes log** (a line and Enter; a call, a message, what they
    said; editable, re-datable, deletable with Undo; searchable, here and
    from ⌘K);
  - **you owe them / they owe you**, with due and expected dates, overdue
    ones and when a promise moved;
  - other things with them, and follow-ups;
  - **important dates**;
  - about them, and keep in touch;
  - **history**: kept and cancelled commitments, and everything finished
    with them.
- **Commitments** (its own page, `g k`): every promise and request, both
  ways, derived from your tasks (no double entry). Each is outstanding,
  **overdue**, **moved** (renegotiated: "moved from Dec 5"), **kept** or
  **cancelled**. Yours can be marked kept from there; theirs can be nudged.
  *Kept and cancelled* reads the whole history from the server, a page at a
  time, by words, person, side and state (offline, it shows the two weeks the
  device keeps, and says so).
- **Waiting On** is derived: status *waiting*, plus every open task whose
  responsible person isn't you.
  - Its sections: *Follow up today* · *You handed off* · *Owed to you* ·
    *Conversations to follow up* · *Waiting for something*.
  - Each item shows how long it's waited and its expected date.
  - Anything past its expected date, or waiting more than two weeks, is
    marked.
- **Nudge** (*Followed up*): records that you followed up, with an optional
  note of what was said, and when to follow up next. The note goes in their
  log and the task's. It **sends nothing** and makes no task.
  - With their contact details kept, Nudge also **drafts a short message**
    about the task ("Hi Sam, just checking in: are you still able to book the
    van (we said Fri)?"), yours to change. *Copy* it, or open it in **Messages, WhatsApp or email**
    (their preferred way first), or call. A link only opens your app with the
    text ready: **you** send it, or don't (Phase 5, R23).
- **Replied:** finishing a reply (a task with a channel, for or from
  someone) logs "Replied" on them.
- **Important dates** (birthday, anniversary, any date), each a yearly
  routine on the person:
  - a reminder at 9 AM on the day, and optionally 1, 3, 7 or 14 days before;
  - an optional prep task ("buy a gift") open from 3 days to a month before,
    until the day;
  - the year is optional ("turns 61" when it's known); a 2/29 date is 2/28
    in other years.

## 10. Projects, areas and templates

- **Projects** (built in Phase 4) are finite outcomes with a defined "done":
  - outcome (what done looks like), area, status (planning, active, on hold,
    done), deadline;
  - sections and subtasks; **milestones** (a task marked as one, with its
    date);
  - dependencies ("waits for": a task waiting on an unfinished one isn't a
    next action);
  - a notes log and **history** (every change to it and its tasks).
- **Progress you can trust:**
  - a pip for each task, so a two-minute call and a weekend's work aren't
    averaged into one number;
  - milestones counted apart;
  - "about 4 h of 9 h of work" only when estimates cover the work (80% of
    tasks).

  There's never a lone percentage.
- **Next actions:** the first thing you can do in each section (not waiting
  on anyone, not blocked, available).
- **Needs attention** (the list's top, each project, Overview, the area), each
  with its reason:
  - overdue;
  - a milestone's date passed;
  - deadline at risk (a week or less, more than half open);
  - stalled (nothing for 14 days);
  - no next action (everything waiting or blocked, or nothing left).

  A healthy project shows nothing. The thresholds (14 days, a week, half)
  are your defaults in Settings → Projects; a project can have its own or turn a
  rule off (Phase 5, R25).
- **Archive** a project: it and its tasks leave every list, kept whole;
  restore from its page or the Archive's *Projects* tab brings it back as it
  was.
- **Areas** are ongoing responsibilities. An area's page is its dashboard:
  - what good looks like;
  - its projects with what needs attention, its routines, its open tasks;
  - what others owe you there;
  - what got done in the last two weeks.
- **Area reviews:** an optional cadence (every week, two weeks, month or
  three months).
  - When one is due, the page lists what to look at: projects needing
    attention, overdue tasks, undated tasks untouched for a month, and what's
    waiting on others.
  - *Reviewed* starts the clock again.
  - Overview names areas due for review.
- **Project views** (Phase 5): the same tasks as a **List**, a **Board** or a
  **Timeline**; a change in one is in the others at once.
  - *Board:* columns by section, status, priority, person or a choice field;
    drag a card between or within columns (or Alt+arrows, or its *Move to…*
    menu, which is the phone's way); *Add a card* in a column; select several
    (⌘/Ctrl-click, or a long press) and change them together; cards can show
    your fields.
  - *Timeline:* days, weeks or months. A span of work is a bar, a planned day
    a dot, a deadline a flag, a milestone a diamond; arrows join a task to
    what it waits for. What's overdue or likely to slip says why. Tasks
    without dates are listed apart and never given one; nothing gets a
    made-up length. Moving a task that others wait for asks whether to move
    them too.
  - *List:* drag a task to another place or section (its subtasks go with
    it), or use Alt+↑/↓; on a phone each task has a *Move* button. The order is
    the Board's order, and that of any view sorted by hand.
  - A filter, a grouping and a layout can be **saved as a view** of the
    project.
- **Custom fields** (Phase 5): made once in Settings → Fields, chosen per
  project, set from a task's *More*. They work in filters
  (`field:Amount>100`, `field:Room="Control room"`), sorting, Board columns
  and cards. Creating a task still needs only a title.
- **Files** (Phase 5): up to 25 MB each on a task or a project (1 GB in all),
  stored privately with your data and opened only when you're signed in;
  there are no public links. Removing one can be undone.
- **Templates** (Phase 5, for projects): save a project as one, or start from
  scratch.
  - Sections and subtasks, checklists, milestones, dependencies, people and
    roles, estimates, priorities, reminders, your fields, optional steps, and
    variables (`{{month}}`, `{{year}}`, your own like `{{room}}`).
  - Dates count from the project's **start** or its **deadline** ("2 days
    before the deadline"; "1 month after the start, less 1 day"), right across
    month ends and clock changes.
  - **Make a project** shows every step with its dates first. Leave a step
    out, rename it or change a date for this project only; the template stays
    as it was.
  - Editing a template makes a new version; projects already made keep the
    version they came from.
  - **Starter templates** (an optional library: moving home, a room or
    studio, a trip, monthly finances, annual admin, home maintenance, an
    event, a general project). Each can be looked at; *Add to my templates*
    makes an ordinary template of your own. Nothing is made, and nothing is
    added to your account, until you choose.
  - Other kinds (a task, a checklist, a routine) and appointment-link
    defaults are later.
- **Recurring projects** (Phase 5): a routine can make a project from a
  template each time (*Monthly finances*, *Quarterly taxes*), on a schedule or
  after the last one's done. Each month's project is its own, with its own
  history. Finishing the project finishes that time. An unfinished one
  follows the routine's choice: **ask me** (the default: it's listed in the
  Inbox and the weekly review to keep, finish, skip or cancel), carry each
  (up to a limit), shift, or let it go (archived whole, restorable).
- **Scale guard:** no resource levelling, no Gantt baselines, no portfolio
  dashboards. Projects stay personal-sized.

## 11. Calendar and appointment-relative tasks

- **Day, Week, Month and Agenda** (Phase 6). Seven kinds of thing, each with
  its own colour and shape, each can be hidden: events from your calendars,
  appointments (made here, or an event a task is tied to or you marked),
  scheduled tasks, deadlines, time blocks, routines, and prep and follow-ups.
  Each calendar can be shown or hidden. On a computer, Day and Week are time
  grids: drag across empty time to block it for a task or make an appointment,
  drag a block to move it, drag its edge to resize it, or Alt+↑/↓. On a phone,
  Day has the week above it, Week is a list of days with each day's free time,
  and Month is a compact month with dots (tap a day to see it). Every change
  can also be made in its sheet. A device keeps events from a month back to
  six months ahead offline; further out is fetched while you're online.
- **Google Calendar** (Beta until checked with a real account): reads the
  calendars you choose, and writes only to its own **Ash Tasks** calendar (time
  blocks). It can't change your other calendars or events (it never asks for
  that permission). Changes in Google arrive within minutes; it says when it
  last updated and when it'll try again, and asks you to reconnect if Google
  stops accepting it.
- **Appointment-relative tasks:** link a task to an event as *before it*,
  *after it*, *during it* or *related*, timed either by elapsed time ("30 min
  before", "1 h after it ends") or by your calendar's days ("2 days before",
  "the next day at 9 AM"). Four quick choices cover the usual cases (2 days
  before, 30 min before, 1 h after it ends, the next day). Each link has its
  own behaviour:

| Setting | Choices | Default |
|---|---|---|
| Which dates follow the appointment | any of scheduled · deadline · available from | scheduled |
| When it moves | **move automatically** · **ask me** · **leave it** | ask me |
| When it's cancelled | **ask me** · **cancel the task** · **keep the task** · **unlink** | ask me |
| Completed, in progress, or rescheduled by hand | never moved (a manual reschedule pins it) | fixed |

  Each link's choices can be changed in the appointment's sheet. When an
  appointment moves or is cancelled and a link asks, the question waits on
  the Calendar and Today; a change from Google also sends one notice.
- **Time blocks:** time set aside for a task (the task isn't copied); several
  per task. Marking one done can add its length to the task's time spent (the
  task stays open); removing one leaves the task, and keeps time already
  recorded. Changed here and in Google at once, it's a conflict you settle.
- **Capacity:** your hours, a buffer around busy events, and protected time
  (Settings → Calendar). Each day shows its free time, blocked time (known)
  and estimated time apart; a task with no estimate is counted and named,
  never given a length. Today counts from now. Overlaps, blocks outside your
  hours and days over capacity are flagged, never blocked; moves and open
  slots are offered, and happen only when you press them.
- **ICS:** a private address for Apple Calendar, Outlook or Google to subscribe
  to (your tasks with a day, deadlines, blocks and appointments made here; a
  new address turns the old off), and read-only subscriptions to other
  calendars' ICS addresses, refreshed hourly.

## 12. Reviews

**End of day** (built in Phase 3; two minutes; optional; the evening
reminder can be switched off). **Nothing moves unless you choose it.**

1. **What you got done:** today's finished tasks and routines.
2. **Still open:** each unfinished item, decided one at a time or several
   together: *Tomorrow* · *Pick a day* · *Someday* · *Hand off* · *Cancel* ·
   *Done*. Anything you leave stays exactly where it was.
3. **Routines:** what was done and what wasn't done in its window. Nothing is
   owed: a missed one is in its history, not added to tomorrow.
4. **Replies and promises** still outstanding, oldest first.
5. **Tomorrow's priorities:** pick up to three; they lead Today tomorrow.
6. **That's my day** records that you've reviewed it, so the evening
   reminder doesn't come. Undo works on every decision.

**Weekly** (built in Phase 5; about fifteen minutes; from End of day's
*Weekly review*, or Today's prompt at the start of a week; your place is kept, so another device resumes at the same
step; a step is skipped when there's nothing in it). It complements the end
of day, and **nothing changes unless you change it** (each change can be
undone):

1. **What you got done** in the last seven days, and projects finished
2. **Your Inbox:** give each a day, a place, or let it go
3. **Unfinished and overdue:** past their deadline, planned for an earlier
   day, and any routine asking what to do with an unfinished time
4. **Due in the next week**
5. **Your projects:** progress, what needs a look and why, the next actions
6. **Waiting on others:** follow-ups due, past when expected, waiting two
   weeks or more
7. **What you owe**
8. **Routines and weekly goals:** done, not done in its window, skipped,
   progress toward a weekly goal
9. **Areas due a review**
10. **Next week's priorities:** up to five, shown at the top of Today all week
11. *"Anything else on your mind?"* (one line each, into the Inbox)

*Next week on your calendar* (after step 4, when next week has something):
each day's appointments and load, flags, and the week's preparation (Phase 6).
The end of the day shows tomorrow's calendar and what's still to prepare.
Suggestions waiting join with Phase 7 (plan.md R31).

## 13. Navigation, views and search

**Sidebar** (desktop): the daily items on top, then *Library*, *Pinned*,
*Review*, and Settings at the bottom (it can't be hidden):

```
Today · Overview · Inbox · Upcoming · Calendar · Communications · Waiting On
LIBRARY   All Tasks · Routines · Projects · Areas · People
PINNED    your views, projects, areas, people
REVIEW    Insights · Archive
⚙ Settings
```

- **Customisable** (*Arrange*, as in SCALE Media): reorder, hide and pin.
  Stored on the server, so it follows you across devices.
- **Phone (≤ 760 px):** a bottom tab bar with four of your choice (default
  Today · Inbox · Communications · Calendar) plus **More**, and a floating ＋
  for capture. A top bar holds the page title, search and the bell. Every
  phase's work is checked at 390 px.
- **Saved views:** any filter, sort, grouping and layout (list, board,
  calendar), with a name and icon, pinnable. Built-in: *Quick wins ≤ 15 min*,
  *Errands*, *Calls*, *Replies owed*, *Stale*, *No date*, *Bills this month*,
  *Frequently postponed*, *Promises*.
- **Search** (`/` or ⌘K) covers tasks, notes, projects, people, routines and
  events. It tolerates typos and accepts operators
  (`is:waiting area:Home due:<7d @Sam #bills -is:done`), the same language as
  saved views. ⌘K also runs commands (*New project*, *Go to Mom*, *Pause
  Household*, *Start focus*).
- **Keyboard:** `q` add · `/` search · `g t` / `g o` / `g i` / `g u` / `g c` /
  `g m` / `g w` to go to Today, Overview, Inbox, Upcoming, Calendar,
  Communications, Waiting · `j` / `k` move · `x` select · `c` complete ·
  `t` / `w` / `d` tomorrow, next week, date · `s` someday · `e` edit ·
  `f` focus · `⌘Z` undo · `[` sidebar · `?` help.

## 14. Notifications

Built in Phase 3 (how it works: ARCHITECTURE.md §12).

- **Channels:**
  - the in-app **bell** (always);
  - **Web Push** to each device you turn it on for (on iPhone, only once
    added to the Home Screen);
  - **Discord**, a webhook to your private channel.

  Each kind chooses its channels.
- **Kinds:**
  - task reminders: at its time, before a timed deadline (60 min by
    default), at a set moment, or relative to any of its times;
  - routine sessions when their window opens (your Messages: **one**
    reminder per session for all platforms, listing only those still open,
    and none if you've done them all);
  - follow-ups due (09:00);
  - a **morning agenda** (07:30) and an **evening review** reminder (21:00,
    not once you've reviewed the day);
  - system (Discord stopped working).
- **Per task and routine:** follow your defaults, have their own reminders, or
  none, and optionally **escalate**: still not done 30 minutes later, once more
  by Discord (your choice of channels).
- **Calm by design:**
  - Quiet hours (default 22:30–07:00) hold push and Discord until morning;
    the bell still gets it, and a high-priority item isn't held.
  - Several due together arrive as **one** message.
  - A reminder more than 2 h late (the server was down) isn't sent, and the
    history says so.
  - Anything already done is never sent.
- **Actions:** **Done** and **Snooze** from the notification (and from the
  bell or the history). Done is a normal change with history and Undo.
- **History:** what's coming today, and everything sent in the last 90 days
  with each channel's outcome. Failed deliveries are flagged with the reason
  and what to do (turn push on again; set the webhook again).
- **Honest delivery:** at least once. A repeat after a crash replaces itself
  on a device (same tag), but Discord can't de-duplicate, so it's never
  promised exactly once.
- **Not built:** a daily cap with overflow to a digest (bundling and quiet
  hours cover it so far; see plan.md R16), and suggestion notifications
  (Phase 7). Calendar reminders (before each appointment, and when a block
  starts if you ask) and appointment-change notices arrive as reminders
  (Phase 6).

## 15. Insights (never a grade)

Completion history · routine and goal adherence (done ÷ (done + missed); skips
and pauses excluded; partial progress shown) · time by area and project ·
estimated against actual · frequently postponed (with a prompt: *break it
down, delegate or drop?*) · overdue load over time · commitments outstanding ·
delegated aging · weekly workload against capacity. Every chart has a table
and a CSV.

**As built in Phase 7:** *Insights* (in the sidebar) counts the last 4, 8, 12
or 26 weeks from the server's full history, as ten tables, each with *How it's
counted* and a CSV: finished week by week (beside how many were musts or
promises, deadlines met and the estimated hours of what was done, so finishing
small things doesn't look like more); planned and done; routines (done in the
window, late, not done in the window, skipped, with no streaks); time recorded
by area and project; estimated and recorded; overdue now, by how long; promises
and requests (kept on time, late, renegotiated, open); waiting on others
(median days); projects finished and stalled; tasks moved again and again.
Workload against capacity is on the calendar and in *Your day* rather than
here. It needs a connection.

### 15.1 Suggestions (Phase 7)

Useful things to do, found in your records by plain rules: an overdue promise;
no reply (waiting long or past its date, with no follow-up set); a follow-up
to set; a stalled project; deadlines your free time won't cover (and a
project's, R35); preparation for an appointment in the next two days; a large
task to split into sessions; an overloaded day with optional work that could
move; a routine often not done in its window; an area with nothing done in two
weeks; a likely duplicate; one task holding up several. Each says what it
noticed and why, and offers an action (one change, one Undo), *Look*, *Not
now* (tomorrow, in three days, next week) and *Dismiss* (with a word on why:
not useful, wrong, already handled). A dismissed one stays away until its facts
change (a new date, more work, different titles); a snoozed one comes back on
its day. They're on **Suggestions**, in *Your day* (three), the Overview and
the weekly review. Notifications stay quiet: the morning agenda mentions them,
and urgent ones (an overdue promise, preparation within a day, too little time
in the next two days) send at most one notice a day, in the app only unless
you choose push.

### 15.2 Scheduling help (Phase 7)

In a task's *Calendar*, **Find time** offers open slots (your hours, less
protected and busy time and blocks, within that day's free time, after what it
waits for, before its deadline) or, for more than 90 minutes left, work
sessions of up to 90 minutes, one a day; *Block it* makes the time block. A
suggestion offers to move optional work off an overloaded day (never a must, a
promise, past a deadline or past what depends on it). Nothing is sized without
an estimate, and nothing moves until you choose.

### 15.3 Ask (Phase 7)

**Ask** answers questions about your own records, each with the records it's
built from and *How this was worked out*: what's most important today, what
you're waiting on, what you promised this week, which projects are behind,
what to prepare for tomorrow, how much time you have this week, what you've
neglected (in an area you name, or Home for "household"). These are answered on
the device, offline too, without AI. Another question can go to AI if you've
turned it on: it reads only through a few read-only lookups, its answer links
to what it looked at, and any change it suggests is shown with *Approve*, one
at a time, as an ordinary change you can undo.

## 16. History, undo and archive

- Every change is recorded with its source (you, a job, sync, AI, the API).
- **Undo** (toast for 10 s, or ⌘Z) reverses a whole action: a bulk edit, a
  bulk capture, a completion.
- **Conflict-safe undo:** undo never overwrites a change made after it on
  another device or by sync. Fields changed since are left alone, and the toast
  says what couldn't be undone and why.
- **Edits from two devices:** a stale save of the same field is refused with a
  side-by-side choice. Changes to different fields merge automatically.
- **Archive:** completed, skipped, canceled and missed items (searchable),
  archived projects and areas, and **Trash** (restorable for 30 days).

## 17. Settings

**Settings → AI (Phase 7).** AI is optional and off. If the server has a
provider configured, this page says what it's for (reading pasted text,
free-form questions), exactly what's sent for each and to whom, and asks you to
agree before turning it on; it shows your requests today and this month
against the limits. Without a provider, it says so: everything else works.

**Settings → Security and Devices (Phase 8).** Passkeys: add one on each
device (named, with when it was last used), sign in with it alone or use it
instead of the code, remove it with a fresh code; the password, authenticator
app and recovery codes always remain. Devices lists sign-ins still waiting for
a code ("password entered, no code yet": if that wasn't you, change your
password), and *Sign out everywhere and turn off access* ends every other
session, API token, the calendar address and the Discord webhook at once.
API tokens can expire after 90 days or a year. Turning push on and setting
Discord ask for a code first; signing a device out turns its push off.

**Settings → Export your data (Phase 8, R30).** One button makes a .zip of
everything that's yours, readable without Ash Tasks: notes in Markdown (open
tasks by project, finished tasks by year, projects, people, routines, notes),
spreadsheets (tasks, routines and their occurrences, commitments, time,
calendar, custom fields, history), the complete record as JSON, a calendar
file and your attachments in folders. A manifest and `SHA256SUMS` let you check
it's complete. No credentials are ever in it. It needs a code from the last ten
minutes. The page says how an export differs from a backup: an export is
yours to read anywhere; a backup brings Ash Tasks itself back.

Profile and time (current and home zone, 4 AM rollover, week start, working
hours, capacity) · Navigation · Defaults (estimates, reminders, collapse of
completed items, follow-up cadence, appointment-link behaviour, necessity by
preset) · Notifications (channels per kind, quiet hours, bundling, defaults
for tasks and routines, agenda and review, escalation, Discord, push on each
device, test) · This device (saving, storage, install the app) ·
Integrations (Google Calendar, Anthropic, Discord, email-in) · API tokens ·
Security (password, two-factor and recovery codes, signed-in devices) · Data
(export, backups and off-site status, Trash; import isn't built) · Templates · Tags and
fields · What's new.

## 18. Experience rules

- **Progressive disclosure:** creating needs only a title. Detail shows set
  fields only, and the rest sits behind **＋ More**. Routine editing starts from
  presets, with *Advanced* (set positions, overflow, zone mode) folded away.
- **Copy:** plain, short, second person. Say what happened and what to do next.
  *"Morning messages done · next at 10 PM. Undo"*. A miss is *"Not done in its
  window (10:00–13:00)"*, never *Failed*.
- **Speed:** quick-add feedback within 100 ms. Today's first paint within 1 s
  on a mid-range phone. Interactions never wait on the network (optimistic,
  then confirmed).
- **Accessibility:** WCAG 2.2 AA, full keyboard use, visible focus, keyboard
  alternatives for every drag, 44 px touch targets, reduced motion respected.

## 19. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | API p95 < 150 ms for Today, Overview and All Tasks at 20 k tasks / 80 k occurrences. Search p95 < 200 ms. |
| Durability | Postgres is the source of truth. The device holds caches and the outbox only. Encrypted backups every 3 h (if changed) and an off-site copy nightly. Restore is tested in CI. |
| Correctness | The recurrence engine is deterministic and DST-tested in nine zones. Every background job is idempotent. |
| Security | Password plus TOTP, or a passkey; database sessions per device, a new token at the second factor; CSRF protection; a strict CSP; sealed secrets; encrypted backups; rate limits counted before each check. Every API route requires sign-in (tested). Reviewed by separate reviewers in Phase 8 (docs/security-review.md). |
| Privacy | No trackers. Fonts are self-hosted. AI receives only the text you choose to process. |
| Data isolation | Its own Railway service, database and secrets. Nothing shared with the other sites. |

## 20. Requirements challenged, and what isn't built

| As first briefed | Resolution |
|---|---|
| Recurrence as a task field | **One engine:** adding a repeat turns the task into a routine. Specular's two separate systems show the cost of the alternative. |
| Nine stored states | Lifecycle is stored; scheduled, blocked, overdue and delegated are derived (§4.3). |
| Fourteen equal navigation items | Grouped, customisable, with a phone tab bar (§13). |
| Waiting On as a manual list | Derived from roles and status (§9). |
| *Responsible* on every task | No responsible person means you. |
| Priority as the main signal | The attention score ranks; priority is one input (§5.3). |
| Actual duration at every completion | Asked only when a timer ran, or per area by choice. |
| Only AI changes need approval | **All** plan-changing automation goes through suggestions. |
| Time blocks in the main calendar | A dedicated Ash Tasks calendar (§11). |
| "Conditional tasks" | Bounded to dependencies, outcome-based follow-ups and waiting triggers. No scripting engine. |

**Not built, on purpose:** multi-user collaboration (the data model allows it
later), chat, gamification, invoicing, journaling, enterprise project
features (resource levelling, portfolios), location-triggered reminders (PWAs
can't do background location), and reading iMessage, WhatsApp or SMS (no API
exists; capture is by share sheet, Shortcut, paste or forward).
