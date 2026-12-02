# Accessibility and usability review (Phase 8)

Every major screen was checked on a computer (1280 × 800) and on a phone
(390 × 844, touch), automatically and by hand. This lists what was checked,
what was found, what was changed, and what's left.

## Automated: axe on 32 screens, desktop and phone

`e2e/a11y.spec.ts` opens 32 screens (Today, Inbox, Upcoming, Calendar in its
day or week view and in Month and Agenda, Overview, All tasks, Projects, Areas, People, Routines, Communications,
Waiting On, Commitments, Capture text, Suggestions, Ask, Insights, Archive,
Templates, the weekly review, Notifications, What's new, and Settings with its
Security, Notifications, Calendar, Backups, Status, Devices and This device
sections) with some data in them, and runs axe-core 4.14 with the WCAG 2.0, 2.1
and 2.2 A and AA rules. A serious or critical finding fails the build; every
finding is written to `test-results/a11y-<desktop|phone>.json`.

The spec seeds enough of everything that each screen shows its rows, chips,
routine sessions, meters and a notification, not just its empty state (a person,
a task waiting on them, one promised to them, overdue tasks, two routines, a
project).

Over four passes (a little data; the whole e2e suite's data, which showed
what the first seed didn't; a time block on Today and in the calendar; then
Month and Agenda added to the screens) axe reported nine
rules: three critical (`aria-required-parent`, `aria-required-children`,
`aria-allowed-attr`) and six serious (`label-content-name-mismatch`,
`nested-interactive`, `target-size`, `aria-prohibited-attr`,
`scrollable-region-focusable`, `color-contrast`). All fixed:

| Finding (axe rule) | Where | Fix |
|---|---|---|
| Critical: `aria-required-parent`, `aria-required-children` | Calendar's day headers were a `role="row"` with no grid around it; Month's day cells sat in its grid with no rows | The role removed from the day headers (buttons in a plain row); Month's weeks are rows now (`display: contents`, so the layout is the same) |
| Critical: `aria-required-parent` | What to do first (Today, Overview): each task row (a list item) sat inside another list item | A plain list of rows; each row's reasons are its description (`aria-describedby`), so a screen reader reads the title, then why |
| Critical: `aria-allowed-attr` | Routine sessions (Today, Communications): the tick buttons had `role="listitem"` and `aria-pressed` together | The list roles removed: they're toggle buttons in a labelled section ("Messages, Evening", with "1 of 3") |
| Serious: `label-content-name-mismatch` (WCAG 2.5.3, label in name) | The sidebar's *Hide sidebar* button was named "Hide the sidebar"; the calendar's day headers and the phone's week strip were named only by their full date, not what they show ("Mon 7"); protected time's weekday buttons ("Mo"); Waiting On's *Got it* named "Received: …"; the sidebar's Notifications and Settings links named "Notifications: 2 unread" while showing "Notifications 2"; a calendar event's name left out the detail under its time; Month's chips show "2 PM Dentist" but were named "Appointment: Dentist, 2 PM" | Each name now holds the words on screen, in their order: the full date, weekday or count in words follows for screen readers ("Notifications (2 unread)", "Appointment: 2 PM Dentist, 2 PM – 3 PM"), and a collapsed sidebar keeps each link's name |
| Serious: `nested-interactive` | Waiting On and Commitments: the whole row was a button with the person's name, a link, inside it | The title is the button and its tap area still covers the row; the person's name is a link of its own, above it |
| Serious: `target-size` (WCAG 2.5.8) | Those person links, 22 px tall inside the row's button | 24 px at least for any chip that is a link, and no longer inside another target |
| Serious: `aria-prohibited-attr` | Overview's routines meter and a routine's last-few dots had a label but no role | `role="img"` with the label ("4 of 10 done") |
| Serious: `scrollable-region-focusable` | The calendar's hours, and Insights' tables on a phone, scrolled but couldn't be reached by keyboard | Focusable regions, named ("Hours of the day", "<section>: table") |
| Serious: `color-contrast` | Tertiary text on the lighter row background: routine presets and the Routines list, Overview's project lines, notifications' times, the count on the selected Commitments filter; secondary text on a time block's mint row in Today's calendar (3.8:1); a block's time on its mint in the calendar (4.0:1); another month's days on a phone's Month, faded with opacity | The secondary text colour on rows (≥ 4.5:1 on every surface; tokens.css says tertiary is for panels and darker); a quieter white on a block's row (about 6.7:1); the block's time at 90% ink (5.0:1); the tertiary colour for another month's days, with only their dots faded. The tokens themselves weren't changed |

**Now:** no findings of any impact, on any of the 32 screens, on either size,
with the seeded data and with the whole suite's data.

## Keyboard

Checked in the same spec and by hand:

- **Focus is always visible:** each element Tab reaches shows the focus ring
  (the salmon focus token).
- **Dialogs** (search, quick add, and every dialog built on the shared
  `Dialog`) are native modal `<dialog>`s: focus moves in when they open, the
  page behind can't be reached, and Escape closes them. The spec checks the
  search dialog end to end: Tab stays inside, Escape closes it, and focus goes
  back to the Search button.
- **Shortcuts** (`q` add, `⌘K` search, `j`/`k` move, `x` select, `[` sidebar)
  don't fire while you type; the full list is under `?`.
- **Long lists** show their first 100 tasks; *Show more* and *Show all* are
  ordinary buttons, so `j`/`k` reach the rest once shown.

## By hand, screen by screen

| Area | Checked | Result |
|---|---|---|
| Labels | Every input has a visible label or a name that matches its placeholder purpose; icon-only buttons are named | Fixed the mismatches above |
| Targets (phone) | Every control at 390 px | See below |
| Responsive | 390 px: no sideways scroll on any screen (the phone e2e checks it); tables scroll inside their own region | Held |
| Empty, loading, error and offline states | Each list says what's empty and what to do; failures say what happened and offer *Try again*; offline shows the sync line and keeps working | Held |
| Unsaved changes | Changes save as you make them (the sync line says *Saving…* / *All saved*); signing out with changes waiting asks first | Held |
| Undo | Every change made from a list, a sheet or a suggestion can be undone from its message or the task's history | Held |
| Words | "Not done in its window", never "failed"; no scores or streaks; second person throughout | Held |
| Dates, times, time zones and DST | Dates follow your zone and your day's rollover; a wall time that doesn't exist (spring forward) moves forward, one that happens twice takes the earlier; checked against Intl in 14 zones over twenty years (`test/time.test.ts`) | Held |
| Navigation | Phone tabs and *More*; desktop sidebar; every screen reachable both ways | Held |

## Touch targets on the phone

The product's own rule is 44 × 44 px on a phone (WCAG 2.2's AA minimum, which
axe checks, is 24 px). A script measured every link, button, field and select in
the page and the phone bars on 20 screens at 390 px with touch, with data on
them.

**Before:** 36 px small buttons (`.btn.sm`, icon buttons) on most screens;
34–40 px filters and segments (All tasks, Commitments, the calendar); 42 px
capture field and send button; links that stand on their own at 15–21 px
(Overview's widget links, *All routines*, Settings' back link, Status' *Open its
settings*, Overview's week days, a project's name under Needs attention); the
calendar's all-day chips at 32 px; the phone header's wordmark at 21 px.

**Fixed** in one place at the end of each stylesheet (phone widths only, so the
desktop is unchanged): small buttons, icon buttons, selects, filters, segments
and the capture field are at least 44 × 44; links that stand on their own get a
44 px tap area from padding that's cancelled by a negative margin, so nothing
around them moves; the calendar's chips and week rows are 44 px tall.

**After:** everything at least 44 px in both directions, except these, on
purpose:

| What | Size | Why it's left |
|---|---|---|
| Links inside a sentence ("Connect Google Calendar to see your events too") | a line of text | WCAG's inline exception: making a word in a sentence 44 px tall would break the sentence |
| A row's person chip in Waiting On and Commitments, and chips in task rows | 24 px tall | A second, smaller way to the same place (the row's own target is the whole row, 56 px or more; the person is also in the task). 44 px chips would double each row's height |
| The title button on Waiting On and Commitments rows | 24 px element | Its tap area is the whole row (≥ 56 px), drawn by the button itself |
| Checkboxes and radios | 18–20 px | The label around each is the target, 44 px tall |
| The calendar's events in the day and week grids | as tall as the event lasts | Their height is the time they take (WCAG's essential exception); each opens from the agenda list too, which has 44 px rows |

Every screen still fits 390 px with no sideways scroll (checked on the same
screens, and by the phone e2e on every screen it visits).

While checking the phone screens, two older layout bugs showed up and were
fixed: the weekly review's priority picks used a `.prio` rule that also matched
the **!** mark in a task's title, so a high-priority task showed its ! on a line
of its own, in a grey box, on every list (the rule now applies only inside the
review's list); and a task's reason line never wrapped, so a long one ("For
Furniture delivery, Sun, 8 PM – Mon 12 AM GMT+4 (11:00 AM ET there)") widened a
phone page past 390 px (it wraps on a phone now).

## What's left

- Screen-reader passes with VoiceOver (iPhone, Mac) and TalkBack (Android)
  haven't been done: axe and the keyboard checks don't replace them. Worth
  doing in the first weeks of real use; anything found goes in the register.
- Colour contrast was checked by axe for text; the charts' colours weren't
  part of this pass (Insights shows every number as a table as well).
