# 9 · Challenged requirements, overlooked use cases, additional features

## 9.1 Requirements challenged, and what's recommended instead

| # | As briefed | The problem | Recommendation (already reflected in 02–08) |
|---|---|---|---|
| C1 | Every task supports *recurrence rules* | Two ways to repeat (a task field **and** routines) means two engines and two sets of edge cases. Specular has exactly this split (task `repeat` and channel batches), and it shows. | **One engine.** Adding a repeat to a task converts it into a routine (keeping its fields as the template). The task detail shows *"Repeats: every Monday · edit routine"*. |
| C2 | Nine task states | Storing *scheduled* and *blocked* as states lets them contradict the data (a "scheduled" task with no date; "blocked" after the blocker finished). | **Store lifecycle, derive the rest** (02 §2.6.2). The UI still shows all nine, and adds *someday* and *missed*. |
| C3 | Fourteen primary sections | Fourteen equal-weight items is a wall. The daily ones get lost among the reference ones. | **Grouped sidebar:** six daily items on top, *Library* and *Review* groups below, and pinning (03 §3.2). All fourteen remain, and all are customisable. |
| C4 | *Pending* and *Inbox* as states | Without a rule, everything either sits in the Inbox forever or the Inbox is pointless. | Inbox = *untriaged*. A capture that already names a project, area or date **skips** the Inbox (configurable). The Overview nudges after 3 days. |
| C5 | Waiting On as its own list | If delegating and waiting are both manual flags, you'll set one and forget the other. | **Waiting On is derived:** status `waiting` ∪ every open task whose responsible person isn't you. No double entry (02 WAI-1). |
| C6 | Requester and responsible on every task | Setting "responsible: me" 5,000 times is noise. | **No responsible row means you.** Roles appear only when someone else is involved (04 §4.3.4). |
| C7 | Priority on every task | Priority inflates until everything is high. | Keep Specular's four levels, but **rank by the explainable attention score** (deadline, window, follow-ups, blockers), with priority as one signal. |
| C8 | *Estimated and actual duration* | Asking for actual time at every completion is friction you'll start skipping. | Actual = the timer when used. At completion it asks **only** if a timer ran or you switch on *ask me* per area. Insights only use tasks that have both. |
| C9 | *AI-generated tasks remain suggestions* | Calendar sync and rules also change your plan, and the same trust argument applies. | **All plan-changing automation** (AI, calendar moves, rescheduling, automations) goes through one suggestions queue, with per-link *auto* as an explicit opt-in (D12). |
| C10 | *Time blocking* + *calendar synchronisation* | Writing blocks into your main calendar mixes plans with commitments, and a bug could edit real appointments. | Blocks go to a **dedicated calendar** owned by this app (`calendar.app.created` scope). Editing real appointments is a separate opt-in. |
| C11 | *Conditional and dependent tasks* | "Conditional" can grow into a full workflow engine that nobody maintains. | Three bounded mechanisms: **dependencies** (start after X), **outcome-based follow-ups** (when X ends *declined*, create Y), and **waiting triggers** (if no reply by date, suggest a nudge). No general scripting. |
| C12 | *Routine adherence* analytics | Adherence numbers easily turn into streak guilt, which the brief rules out. | Skips and pauses are neutral, there are no streak counters by default, and the copy is *"Not done in its window"*, never *"Failed"* (03 §3.7). |
| C13 | *Configurable notifications* | Configurable doesn't stop noise. Overdue nagging is the main cause of people abandoning task apps. | Overdue notifies **once**. Quiet hours, digests and a daily cap exist, and stale reminders are dropped after downtime (02 NOT-4/5). |
| C14 | *Subtasks and checklists* | Two near-identical concepts confuse. | Clear roles: a **checklist** is ticks inside one task (no dates). A **subtask** is a full task. *Promote to subtask* converts one into the other. |

## 9.2 Overlooked use cases, and how they're handled

| Use case | Handled by |
|---|---|
| **Someday/maybe**: ideas you don't want to lose or see daily | `someday` status, a *Someday* view, and a weekly-review step |
| **Not actionable until a date** ("renew registration — can't before March 1") | `start_after` (defer): hidden until then, separate from scheduled |
| **Waiting on a thing, not a person** (refund, parcel, test results) | `waiting_for` free text + expected-by date + follow-up |
| **Bills with amounts** | A *Amount* custom field (money) on bill routines; the *Bills this month* view totals it |
| **Expiring documents and renewals** (passport, licence, insurance, warranties, subscriptions) | Yearly or after-completion routines with lead-time prep. A *Renewals* view. Optional register (§9.3 #5). |
| **Seasonal maintenance** (gutters in spring and fall) | `freq=yearly, by_month=[4,10]` + a `flex` window |
| **Lead time** ("passport photos at least 6 weeks before the trip") | **Start-by date** = deadline − lead time, shown and fed to Plan my day (§9.3 #7) |
| **Prep for every instance of a recurring meeting** (weekly 1:1 notes) | Event-series-anchored routines (§9.3 #6) |
| **Travel** | Floating routines, a zone-switch banner, vacation mode and group pauses (05 §5.6, §5.13) |
| **Sick or low-energy day** | *Light day* mode (§9.3 #4) |
| **Promises made in conversation** ("I'll send it tomorrow") | Quick add `send Mom the recipe tomorrow ← @Mom` sets Mom as requester. AI extraction proposes these from pasted chats. |
| **Two devices editing the same task** | Optimistic locking with a diff on conflict (02 §2.8) |
| **Errands batched by place** | Locations + `@errands` context + an *Errands* view grouped by location |
| **Gift ideas and personal notes about people** | The person's notes log + tagged someday tasks linked to the person |
| **Something in your head, not in the system** | The weekly review's final step is a free capture prompt |
| **Long absence** (hospital, a month away) | Vacation mode with *pause everything except bills*. Catch-up never floods you. |

## 9.3 Additional features that would materially improve the system

Ranked by value for effort. *Phase* is where it fits; items 1–3 are already in the plan.

| # | Feature | Why it matters | Phase |
|---|---|---|---|
| 1 | **Nudge composer**: one tap opens WhatsApp, iMessage, SMS or email with a drafted follow-up, and logs it | Follow-ups fail because sending them is effort. This removes the effort. | P4 (planned) |
| 2 | **Capture from anywhere**: an iOS Shortcut (share sheet and Siri), an Android share target, an API token | Capture happens away from the app. This is Ash Health's Apple Health ingest pattern, reused. | P3 (planned) |
| 3 | **Plan my day / End my day** rituals | Specular's End my day proved valuable. A daily plan within capacity is what makes Today realistic. | P2 (planned) |
| 4 | **Light day mode** | One tap hides non-essential work for today (no deadline, normal or low priority) and offers to spread it over the week. It respects bad days without losing anything. | P7 |
| 5 | **Renewals and assets register** (car, home systems, devices, documents, subscriptions: renewal date, cost, cancel-by) | Long-cycle responsibilities are the ones that slip. A small register with linked routines makes them visible. | P8 (optional) |
| 6 | **Routines anchored to an event series** (*30 min before every weekly 1:1: review notes*) | Recurring meetings need recurring prep that moves with them | P6+ |
| 7 | **Start-by dates from lead time** | Deadlines alone surface work too late. "Start by" turns a deadline into a plan. | P5 |
| 8 | **Commitments ledger in the weekly review**: everything others asked you for, oldest first | Reliability with people is the highest-stakes part of personal admin | P7 |
| 9 | **"What's next?" for Siri and Shortcuts**: a read-only endpoint answering with the top 3 attention items as speech | A glance without opening the app (car, walking) | P3 / P7 |
| 10 | **Seed templates for life events**: moving, travel packing, doctor visit, tax season, new job, hosting | You don't have to design the checklist under stress | P5 |
| 11 | **System health page**: integrations, last backup, off-site copy, job runs, notification delivery | "Never lie" made visible: you can see the system is working | P8 |
| 12 | **Email-in address + Gmail Apps Script button** | Email is where many requests arrive. Neither path needs Google verification (07 §7.3). | P7 |

## 9.4 Optional: a read-only bridge to Specular

**What:** the Overview's capacity bar could include *"Studio work today: 3 h
20 m (from Specular)"*, read from a small read-only endpoint added to
Specular, with its own token.

**Why it might matter:** your personal capacity and your studio workload
share the same hours. Planning personal work without knowing the studio
load overcommits you.

**Why it's off by default:** the brief makes this system independent. Even
read-only, it couples the two apps' release cycles, and it needs a change in
the Specular repository. If wanted, it's a contained addition after Phase 6
(one endpoint in Specular, one widget here), with no shared database and no
writes in either direction.

## 9.5 Deliberately not built (scope guard)

A general workflow or scripting engine (C11), multi-user collaboration (D5),
chat or comments with other people, gamification or streak rewards,
invoicing or billable time, mood or journal features (better in their own
app, as Ash Health is for health), and location-triggered reminders (07 §7.3).
