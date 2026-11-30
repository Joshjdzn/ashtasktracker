# 3 · Information architecture

## 3.1 Sitemap

```
ash/tasks
├── Overview                /                      default page
├── Inbox                   /inbox                 captures + suggestions
├── Today                   /today                 ?layout=list|timeline
├── Upcoming                /upcoming              ?days=14&all=1
├── Calendar                /calendar              ?view=day|week|month&date=YYYY-MM-DD
├── Waiting On              /waiting
│
├── All Tasks               /tasks                 ?q=…&group=…&sort=…
│   └── Task                /tasks/:id             (also a side panel over any list)
├── Routines                /routines              grouped by routine group
│   └── Routine             /routines/:id          rule, history, occurrences
├── Projects                /projects              ?status=active
│   └── Project             /projects/:id          ?view=list|board|calendar|timeline
├── Areas                   /areas
│   └── Area                /areas/:id
├── People                  /people
│   └── Person              /people/:id
├── Views (saved)           /views/:id
│
├── Insights                /insights              ?range=4w|3m|1y&area=…
├── Archive                 /archive               ?tab=completed|projects|trash
├── Review                  /review/daily, /review/weekly
├── Focus                   /focus/:taskId
├── Search                  /search?q=…            (the palette is the fast path)
│
└── Settings                /settings
    ├── Profile & time      /settings/profile      timezones, rollover, hours, capacity
    ├── Navigation          /settings/navigation
    ├── Defaults            /settings/defaults
    ├── Notifications       /settings/notifications
    ├── Integrations        /settings/integrations (Google, Anthropic, email-in)
    ├── API tokens          /settings/tokens
    ├── Security            /settings/security     password, TOTP, devices
    ├── Data                /settings/data         export, import, backups, trash
    ├── Templates           /settings/templates
    ├── Tags & fields       /settings/fields
    └── What's new          /settings/whats-new
```

**Machine endpoints** (JSON, same auth or an API token):
`/api/capture`, `/api/tasks/:id` (PATCH), `/api/occurrences/:routineId/:key`
(POST complete/skip), `/api/undo/:batch`, `/api/search`, `/api/palette`,
`/api/push/subscribe`, `/api/outbox` (offline replay),
`/hooks/google/calendar` (Google push channel), `/calendar.ics?key=…`
(export feed, its own key, as in Specular), `/healthz`.

## 3.2 The sidebar

Fourteen sections is too many for a daily glance (see 09 §9.1). The sidebar
keeps all of them, **grouped** so the daily ones are always on top:

```
ash/tasks
[ Search…            ⌘K ]
[ ＋ Add task          q ]        ← the yellow "＋" pattern from Ash Health's log button

Overview
Inbox                   4
Today                   9   ●     ← red dot when anything is overdue
Upcoming
Calendar
Waiting On              3

LIBRARY
All Tasks
Routines
Projects                6
Areas
People

PINNED                            ← views, projects, areas, people you pin
◆ Move apartment       62%
◇ Errands
● Mom

REVIEW
Insights
Archive

⚙ Settings                        ← can't be hidden: it's the way back
● Google · synced 2m ago          ← integration health (Specular's "#intake · 4m ago" chip)
```

- **Customisable** (`/settings/navigation`): show, hide and reorder items
  within groups, and pin or unpin entries. Stored server-side (follows you
  across devices). Settings can't be hidden.
- Counts use Specular's right-aligned Bricolage numbers.
  Inbox = untriaged + pending suggestions; Today = remaining non-done items;
  Waiting On = items with a follow-up due (not the total).
- `[` collapses the rail (the ecosystem convention).
- **Phone (≤ 760 px):** the rail becomes the ecosystem's scrolling pill strip
  at the top (Overview, Inbox, Today, Upcoming, Calendar, Waiting On, More…).
  A floating **＋** button bottom-right opens quick-add. It sits in thumb
  reach and is the one addition to the ecosystem's phone pattern, justified
  by how often capture happens.

## 3.3 Global elements (on every page)

| Element | Behaviour |
|---|---|
| **Quick add** (`q`, ＋) | A one-line sheet with a live parse preview (chips). Enter saves; `⌘Enter` saves and opens detail; `Tab` cycles chips. Saves to the Inbox unless the text implies a destination. |
| **Command palette / search** (`⌘K`, `/`) | Search results plus actions plus navigation in one list. Recent items first. |
| **Bell** | Notification centre (Specular `bell()`): unread badge, mark all read, links. |
| **Timer bar** | Green bar at the top while a timer runs (Specular), with a live clock, Stop and ✓ Done. |
| **Undo toast** | Every change that can be undone shows a toast with **Undo** for 10 s (`⌘Z` while visible). Bulk actions undo as one. |
| **Connection state** | Offline: a small dot, plus "3 changes waiting to send". The page stays usable for reading and capture. |
| **Header** | Page title in big Bricolage, with the logical date, time and zone on the right (*"Tuesday 1 December · 9:41 AM ET"*), and *"still Monday's list"* past midnight before rollover. |

## 3.4 Pages

Each entry: **purpose** → content → default grouping/sort → key actions → empty state.

### Overview `/`
*What needs me?* Answered in five seconds (PRD §2.7.12).

```
┌────────────────────────────────────────────────────────────────────────┐
│ Overview                                    Tuesday 1 December · 9:41 AM ET │
├──────────────┬──────────────┬──────────────┬──────────────────────────┤
│ 2            │ 7            │ 3            │ 1                        │
│ OVERDUE      │ DUE TODAY    │ NEEDS A NUDGE│ ROUTINES DUE NOW         │
│  (salmon)    │  (yellow)    │  (charcoal)  │  (dark)                  │
├──────────────┴──────────────┴──────────┬───┴──────────────────────────┤
│ Needs you now                          │ Today                        │
│ ○ Pay rent        deadline today 5 PM  │ 09 ─ ● Morning messages ✓✓○  │
│ ○ Insurance form  due in 2 h · ~20m    │ 10 ─ ▒ Dentist (Google)      │
│ ○ Follow up: Sam  waiting 6 d          │ 13 ─ ▓ Write proposal (block)│
│ ○ Evening messages window opens 10 PM  │ 22 ─ ○ Evening messages      │
├────────────────────────────────────────┼──────────────────────────────┤
│ Routines due                           │ Coming up (48 h)             │
│ Morning messages  ☑ Texts ☑ WhatsApp ☐ iMessage │ Thu 2 PM Dentist  prep 1/2 │
│ Check email       any time today       │                              │
├────────────────────────────────────────┼──────────────────────────────┤
│ Waiting on            oldest first     │ Projects needing attention   │
│ Sam · venue booking   6 d · nudge ▸    │ Move apartment · no next action │
├────────────────────────────────────────┴──────────────────────────────┤
│ The week ahead   ▇▇▅▃▆▂▁  (load vs capacity, Specular dayLoads)         │
└────────────────────────────────────────────────────────────────────────┘
```
Empty sections hide themselves. A fully clear day shows a single calm line:
*"Nothing needs you right now. Next: Evening messages at 10 PM."*

### Inbox `/inbox`
Two groups: **Captured** (newest first) and **Suggestions** (by source: AI,
calendar changes, rules, duplicates). Row actions: area/project picker,
schedule, deadline, someday, delete, → routine. Keyboard: `j/k` to move, `e`
to triage-edit, `s` to schedule, `a` for area, `p` for project, `#` for tags,
`x` to select. Empty: *"Inbox zero. Captures land here until you sort them."*

### Today `/today`
List layout groups: **Overdue** → **Now** (window open / scheduled ≤ now /
due today) → **Later today** (dimmed, collapsed if > 5) → **Done today**
(collapsed). Within a group: attention score, then time. A capacity bar sits
on top. The Timeline layout is a single-day calendar. Actions: complete, ▶
timer, reschedule (`t` tomorrow, `w` next week, `d` date picker), focus (`f`).
**Plan my day** and **End my day** are in the header.

### Upcoming `/upcoming`
One block per day for 14 days: events (context), deadlines, scheduled tasks,
and one line per routine's *next* occurrence. Drag a task between days. A
*Show every occurrence* toggle expands routines. The week load bars sit at the top.

### Calendar `/calendar`
Day, week and month. Layer toggles: Google calendars (each), time blocks,
tasks with times, deadlines (all-day row), routines. Right tray: *Unscheduled
tasks* (filterable) to drag onto the grid. Conflicts show a coral outline,
with an explanation on hover or tap. Month view shows load as a heat tint (Ash
Health's calendar shading pattern).

### Waiting On `/waiting`
Grouped by person (and *Things*: deliveries, refunds). Each row shows what,
who, since, expected by, last nudge, and next follow-up. Actions:
**Nudge** (deep-link message plus a log), **Resolve** (done / back to me /
still waiting), and follow-up cadence.

### All Tasks `/tasks`
A filter bar (operators from 02 SRC-2), group-by, sort, a density toggle and
**Save as view**. Shift-click range select, then a bulk action bar.
Excludes routine occurrences by default (`is:occurrence` brings them in).

### Task detail (`/tasks/:id`, or a side panel)
Progressive disclosure: the top block always shows; the rest appears **only when it has a value**, or under **＋ More**.

```
○ Book venue for Sam's party                          ⋯  ✕
  ▸ Move apartment / Logistics      ^Home   !high
  Scheduled  Thu 12/3 · 2:00 PM · 1 h        Deadline  Fri 12/4
  People     requester: Sam · responsible: me
  ──────────────────────────────────────────────────────────
  Checklist   ☑ shortlist  ☐ call two venues  ☐ deposit
  Subtasks    ○ Ask Sam for headcount (waiting on Sam)
  Notes log   11/30  Called The Loft, no answer
  ＋ More: description · tags · estimate · reminders · depends on ·
           calendar link · location · attachments · energy · custom fields
  ──────────────────────────────────────────────────────────
  History ▸  (collapsed)
```
Fields edit inline and autosave, with an undo toast per field change.

### Routines `/routines`
Grouped by **routine group**. Each card shows: title, plain-English rule,
next occurrence, a 4-week adherence strip (neutral colours), and
pause/resume. A **New routine** form with presets (02 ROU-6) and a live
10-occurrence preview. The **routine page** has Rule (editable, with edit-scope
prompt), Occurrences (past with status, upcoming computed), Exceptions and
pauses, Checklist template, Reminders, and Stats.

### Projects `/projects` and a project `/projects/:id`
The index groups by area and shows status, progress ring, target date and
attention flags. The project page has a header (outcome, dates, progress,
*next action*) and view tabs **List · Board · Calendar · Timeline**, plus
**Notes** and **Files** tabs.

### Areas `/areas/:id`
Header with the area's standard. Sections: Projects, Routines, Tasks,
Waiting On, and an optional *Last reviewed* date with **Review now**.

### People `/people` and a person `/people/:id`
The index is sortable by name, open items and last contact. A person page:
header (name, relationship, preferred channel, **Nudge**), then tabs: *They
asked me* · *Waiting on them* · *Delegated* · *Involved* · *Appointments* ·
*History* · *Notes*.

### Insights `/insights`
Range and area filters. Sections follow PRD §2.7.18. Every chart is in the
ecosystem chart style, with a table toggle and CSV export.

### Archive `/archive`
Tabs: **Completed** (includes canceled, skipped and missed, filterable) ·
**Projects & areas** · **Trash** (restore, delete forever, auto-purge after 30 d).

### Reviews `/review/daily`, `/review/weekly`
Step-by-step pages, with progress saved server-side so a review can be
resumed. The weekly review steps: 1 Inbox → 2 Overdue and carried-over →
3 Waiting On → 4 Projects (each needs a next action) → 5 Areas due for review
→ 6 Next week's load → 7 Suggestions → 8 *"Anything not in the system?"* free capture.

## 3.5 Keyboard shortcuts

Shown with `?`. They're ignored while typing in a field, as Specular's `[` handler is.

| Keys | Action | Keys | Action |
|---|---|---|---|
| `q` | Quick add | `⌘K` / `/` | Palette / search |
| `g o` `g i` `g t` `g u` `g c` `g w` | Go to Overview, Inbox, Today, Upcoming, Calendar, Waiting | `g a` `g r` `g p` `g e` | All tasks, Routines, Projects, People |
| `j` / `k` | Next / previous row | `Enter` | Open detail |
| `x` | Select row | `⇧↑/↓` | Extend selection |
| `c` (or `Space`) | Complete | `⌘Z` | Undo |
| `t` / `w` / `d` | Tomorrow / next week / pick date | `s` | Someday |
| `e` | Edit title | `#` `@` `+` `^` | Tags, person, project, area pickers |
| `f` | Focus on the row | `▶` = `.` | Start or stop timer |
| `[` | Toggle sidebar | `?` | Shortcut sheet |

## 3.6 Progressive disclosure rules

1. **Creation asks for one thing:** a title. Every other field is reached by
   typing tokens, or added later.
2. **Detail shows set fields only.** Empty optional fields live under ＋ More.
3. **Routines start from presets.** The full rule editor (`by set position`,
   overflow handling, timezone mode) sits under *Advanced*.
4. **Advanced pages are reachable, not prominent.** Library and Review groups
   in the sidebar, Settings sub-pages.
5. **Explain derived things inline.** "Blocked by: *Sign lease*" · "Why here: deadline in 2 h".
6. **Defaults are settings, not hard-coded:** estimates, reminders, the
   collapse delay, follow-up cadence, and missed policies by preset.

## 3.7 Copy conventions

The ecosystem rules (01 §1.7): plain, short, second person, saying what
happened and what to do next. Examples:

- After completing: *"Done. Undo"*. A routine: *"Morning messages done · next at 10 PM. Undo"*.
- A missed occurrence (Archive): *"Not done in its window (10:00–13:00)"*, never *"Failed"*.
- A conflict: *"This block overlaps Dentist (2–3 PM). Move it, or keep both?"*
- An integration: *"Google Calendar: last synced 2 min ago"*. On failure: *"Google stopped answering at 9:12 AM. We'll retry every 5 min. Reconnect"*.
