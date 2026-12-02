# Performance with years of history (Phase 8)

How Ash Tasks behaves with one, five and ten years of a person's history: what
was measured, on what, what was slow, what was changed, and what still costs
something. Every number here was measured; nothing is estimated. Ten years is
the case that matters: it's where the slow parts showed up.

**In short:** on ten years of history, every request the app makes while you
use it answers in under 25 ms at the 95th percentile on the server, search in
under 90 ms, and an incremental sync in 8 ms. Six things scaled badly with
history and were fixed (search, the incremental sync, deleting and restoring,
suggestions, Insights, long lists on a phone). What still grows with history:
the first sync of a new device, the export, backups, restoring, and opening the
app on a slow phone with a very large backlog. Those are listed at the end
with their numbers.

## How it was measured

| | |
|---|---|
| Machine | a 4-core cloud container, 16 GB of memory; PostgreSQL 16.15 on the same machine (default settings: 128 MB shared buffers); Node 22.23 |
| Server timings | `npm run measure`: each request through the real app (routing, the session check, validation, the queries, JSON) in the same process, no network; 2 warm-up runs, then 20 timed (export and backup: 1 + 5). p50 and p95 |
| Device timings | `npm run measure:browser`: the production build in Chromium; **desktop** 1280 × 800; **phone** 390 × 844, touch, with the CPU slowed 4× (roughly a mid-range phone). Median of 5 runs. Server on the same machine, so network time is close to zero: on mobile data, add your network's round trips |
| Memory | peak resident memory of a fresh server process doing one export, backup, full sync or restore |
| Data | `npm run seed:history -- --years N` on an empty database (below) |

A real phone and a real network will be slower than these numbers in absolute
terms; what they show reliably is how each thing grows with history, and
where the time goes.

### The datasets

Made by [scripts/seed-history.ts](../scripts/seed-history.ts): one made-up
person's life, deterministic (the same seed makes the same data). Per year:
2,500 tasks (most finished; some with people, checklists, tags, a cost,
subtasks and dependencies), about 4,400 routine occurrences from 18 routines
(daily, twice daily, weekdays, weekly, monthly; 82% done, the rest not done in
their window or skipped), 25 projects, 1,000 notes, 1,500 time entries, 1,450
calendar events, 600 time blocks, 100 links between tasks and appointments, 40
attachments, 52 weekly reviews, and the history of all of it.

| | 1 year | 5 years | 10 years |
|---|---:|---:|---:|
| Tasks (not occurrences) | 2,544 | 12,542 | 25,057 |
| Routine occurrences | 4,423 | 22,037 | 44,056 |
| Calendar events | 1,450 | 7,250 | 14,500 |
| Notes | 1,000 | 5,000 | 10,000 |
| History entries | 9,226 | 45,756 | 91,987 |
| Database (without backups) | 14 MB | 47 MB | 83 MB |
| Tasks a device keeps (open, or finished in the last two weeks) | ~490 | ~1,180 | ~2,050 |

The backlog is deliberately heavy: at ten years, 1,800 tasks are open and 420
are overdue (Today lists 723). Most people will have far fewer; this is a
stress case, not a typical day.

## Results

### On the server (ms)

| What | 1 year p50 / p95 | 5 years p50 / p95 | 10 years p50 / p95 | Size (10 years) |
|---|---:|---:|---:|---:|
| Opening the app (bootstrap) | 1.5 / 2.7 | 1.7 / 2.5 | 1.9 / 3.8 | 0 KB |
| Sync, a new device (everything) | 32.5 / 43.9 | 86.3 / 117.2 | 160 / 222.8 | 6.2 MB |
| Sync, incremental, nothing new | 4.7 / 6.7 | 4.2 / 5.2 | 4.6 / 8.2 | 1 KB |
| Sync, incremental, after edits | 5.5 / 6.9 | 5.8 / 8.8 | 5.8 / 10.5 | 25 KB |
| Search "dentist" | 26.4 / 34.8 | 13.6 / 15.8 | 14 / 19.5 | 44 KB |
| Search "boiler service" | 38.1 / 42.1 | 37.2 / 47.7 | 65.9 / 89.8 | 46 KB |
| Search "Priya" (a person) | 8.4 / 9.2 | 5 / 5.7 | 5.1 / 7.7 | 2 KB |
| Search "zebra" (nothing) | 11.5 / 29.1 | 5.6 / 9.2 | 5.5 / 7.9 | 0 KB |
| New task | 12 / 16.7 | 10.3 / 13.4 | 10.4 / 11.7 | 1 KB |
| Edit a task's title | 11.2 / 14.1 | 11.7 / 14.3 | 12 / 14.4 | 1 KB |
| Finish a task | 9 / 12.4 | 12.3 / 14.7 | 8.8 / 10.2 | 1 KB |
| A task's history | 2.3 / 2.5 | 2 / 2.9 | 2.2 / 2.5 | 1 KB |
| A project's history | 5.2 / 5.4 | 3.4 / 4 | 3.3 / 6.3 | 6 KB |
| A routine's history (90 days) | 6.1 / 8.3 | 8 / 9.8 | 8.1 / 11.4 | 101 KB |
| Done with a person | 4.3 / 5.5 | 6.1 / 6.8 | 5.8 / 9.5 | 44 KB |
| Commitments history | 9.4 / 17.3 | 8 / 11.7 | 7.7 / 12.6 | 68 KB |
| Commitments history, searched ("call") | 7 / 8.2 | 7.2 / 9.5 | 12.3 / 18.3 | 67 KB |
| Archive, first page | 5.2 / 6.8 | 5 / 7.3 | 5.8 / 7.5 | 65 KB |
| Insights, 8 weeks | 32.6 / 36.7 | 49.1 / 65.7 | 71.4 / 92.5 | 6 KB |
| Insights, 52 weeks (R43) | 144.1 / 182.7 | 172.5 / 218.7 | 178 / 233.4 | 12 KB |
| Calendar, a week | 2 / 2.4 | 3.2 / 4.4 | 4.3 / 4.6 | 14 KB |
| Calendar, a month (ten years ago) | 1.5 / 1.9 | 3.9 / 5.7 | 6.1 / 8.2 | 61 KB |
| Export (the whole .zip) | 622 / 712 | 2,772 / 2,927 | 5,758 / 5,956 | 15.8 MB |
| Encrypted backup | 387 / 420 | 1,606 / 1,662 | 3,550 / 3,725 | 6.5 MB |
| Routines job, nothing new | 0.6 / 0.8 | 6.5 / 10.3 | 11.9 / 21 | |

The same rules the device runs, timed on the server over the records a device
keeps (the device runs them again after each change):

| What (shared code) | 1 year p50 / p95 | 5 years | 10 years |
|---|---:|---:|---:|
| What to do first (Today, Focus) | 0.7 / 0.9 | 1.9 / 3.2 | 5.4 / 6.9 |
| Suggestions | 4.8 / 5.9 | 24 / 26.3 | 43 / 68.4 |
| The morning briefing | 7.7 / 9.5 | 26.1 / 34 | 56.6 / 80.8 |

### On a device (median / slowest of 5, ms)

| What | Desktop, 1 year | Desktop, 10 years | Phone, 1 year | Phone, 10 years |
|---|---:|---:|---:|---:|
| Open on a new device, to Today | 534 / 623 | 1,039 / 1,143 | 1,758 / 1,886 | 3,067 / 3,419 |
| … with everything synced | 568 / 653 | 1,073 / 1,176 | 1,792 / 1,905 | 3,441 / 3,467 |
| Open again (its own copy), to Today | 442 / 506 | 858 / 1,087 | 1,473 / 1,697 | 2,712 / 3,686 |
| Open with no network, to Today | 199 / 259 | 447 / 733 | 884 / 1,016 | 1,837 / 1,949 |
| Go to Today | 156 / 162 | 272 / 321 | 440 / 564 | 989 / 1,184 |
| Go to Overview | 147 / 162 | 265 / 300 | 249 / 398 | 717 / 1,086 |
| Go to All tasks | 183 / 263 | 451 / 493 | 412 / 613 | 1,493 / 1,852 |
| Go to Calendar (a week) | 84 / 137 | 85 / 130 | 162 / 233 | 206 / 278 |
| Go to Insights | 68 / 159 | 68 / 249 | 109 / 227 | 142 / 280 |
| Search, first result shown | 45 / 53 | 90 / 158 | 111 / 155 | 236 / 547 |
| Add a task, in the list | 79 / 96 | 90 / 92 | 170 / 249 | 248 / 407 |
| Add a task, saved on the server | 101 / 124 | 140 / 164 | 189 / 296 | 429 / 472 |
| Calendar: next week | 110 / 134 | 128 / 186 | 255 / 370 | 292 / 445 |
| Calendar: next month | 111 / 117 | 114 / 147 | 194 / 276 | 255 / 366 |
| Memory (JS heap) after Today | 13 MB | 22 MB | 13 MB | 23 MB |
| Stored on the device | 3.1 MB | 3.5 MB | 3.0 MB | 3.4 MB |

"Go to" is moving inside the app (no page load), to the screen drawn. On the
phone, interactions are timed once the app has finished opening; while it's
still opening (its sync and first calculations), the first tap waits for that.

### Memory and time for the big jobs

Peak resident memory of a server process (it starts at about 145 MB):

| | 1 year | 5 years | 10 years |
|---|---:|---:|---:|
| Export | 0.7 s, 190 MB | 3.1 s, 319 MB | 7.6 s, 728 MB |
| Backup | 0.5 s, 189 MB | 1.9 s, 398 MB | 4.1 s, 488 MB |
| Full sync (a new device) | 0.09 s, 157 MB | 0.17 s, 170 MB | 0.28 s, 190 MB |
| Restore (of a backup of the same size) | 2.5 s, 166 MB | 10.3 s, 575 MB | 24.2 s, 1,013 MB |

## What was slow, and what was changed

Measured first, then changed, then measured again; outputs were compared
before and after each change (identical, unless noted).

| Found | Why | Change | Before → after (10 years) |
|---|---|---|---|
| **Search read every row** | `word_similarity(q, title) > 0.45` can't use the trigram index | Written as pg_trgm's `q <% title` and `name % q`, thresholds set per transaction (D88) | task search query 117 → 4 ms; notes 39 → 0.1 ms; commitments search 74 → 4 ms; `/api/search` p95 196 → 20 ms |
| **Every sync read every task** | `updated_at > $2 OR id IN (subquery)` can't use an index | Written as a union of indexed lookups; `updated_at` indexes for attachments, sections, reviews (migration 018, D92) | that query 24 → 0.1 ms; incremental sync p95 22.8 → 8.2 ms |
| **Restoring took two minutes** | four foreign keys from tasks had no index, so deleting each old task read every task | indexes under `carried_into_id`, `section_id`, `rule_id`, `area_id` (migration 017) and all of `project_id` (018) (D89) | restore 125 s → 24 s; the trash purge and deleting sections, routines and areas the same way |
| **A new task read every task** | its place after the last one used `parent_id IS NOT DISTINCT FROM $2` | two forms, and an index for the top level | 10 ms → 0.1 ms (task create p50 24 → 10 ms) |
| **A project's history read the whole history** | an `OR` of subqueries, walking all of the history backwards | a union of indexed lookups | p95 39 → 6 ms |
| **Time zones were slow** | every date shown or counted asked `Intl` (3 µs a call, thousands of calls) | for each zone and UTC day with no clock change, worked out from the offset; checked against `Intl` in 14 zones over 20 years (test) | together with the next two rows below |
| **Suggestions compared too much** | duplicate detection worked out trigrams for every pair; each day's capacity converted every event the device keeps | trigrams once per task; events nowhere near the day skipped first | suggestions 208 → 43 ms (identical output) |
| **Insights over a year** | each week re-scanned every task, recomputing days and weeks | grouped once, dates remembered | 52 weeks 880 → 178 ms (identical output) |
| **Long lists on a phone** | Today and All tasks drew every task (24,000 elements for 723 tasks) | a long list shows 100 tasks, then Show more / Show all; a project's reorderable list shows all (D90) | phone: Today 2.1 → 1.0 s, All tasks 3.8 → 1.5 s |
| **Search on the device** | every keystroke rebuilt the needle's pattern and re-split every text (15,000 of them) | the needle worked out once; each text's words and each word's trigrams remembered; no Unicode work on plain ASCII (scores checked identical) | 89 → 15 ms a keystroke (Node); phone search 3.1 s → 0.24 s* |
| **Export used a lot of memory** | JavaScript compression, and every CSV and Markdown file built before any was written | Node's own zlib; the files made one at a time | 10.1 s → 5.8 s, peak 940 → 728 MB |
| **Backups used a lot of memory** | every table held, then serialized twice | a table at a time, the same bytes and the same hash | peak 696 → 488 MB |
| **A `pg` deprecation** | `Promise.all` inside a transaction queued queries in pg's own queue, which pg 9 removes | the db wrapper runs a connection's queries in turn itself (a test fails without it) | no warnings |

\* Part of that is measurement: the first runs typed while the slowed phone
was still opening the app. With the same method, the change took it from
3.1 s to 1.3 s; timed once the app had opened, it's 0.24 s.

Found while measuring and fixed, though not performance: after a change of
`SESSION_SECRET`, the app wouldn't open (its outbox key couldn't be read) and
sign-in failed before recovery codes were tried (security review A-2, A-3);
and the recovery guide's "set up the authenticator on your new phone" had no
screen behind it (Settings → Security → Move to a new authenticator app).

## What still grows with history

None of these is a blocker for daily use; each is a cost you should know about.

1. **A new device's first sync**: 6.2 MB and 160 / 223 ms on the server at ten
   years, about 3 s to Today on the slowed phone. It happens once per device.
   Most of it is notes (a device keeps all of them, for people's pages offline)
   and open tasks.
2. **Opening the app on a slow phone with a very large backlog**: 2.7 s to
   Today at ten years with 1,800 open tasks (1.5 s at one year). The app's own
   work is now small; the rest is the browser compiling the app's code and
   reading and decrypting its stored copy (measured by profiling the open).
3. **Restore needs about 1 GB of memory at ten years** (it reads the whole
   backup at once; 166 MB at one year). Check your hosting plan's memory limit
   is above that before you need it; if it isn't, restore on a machine with
   more memory (docs/recovery.md).
4. **Export: 6 s and ~730 MB at ten years.** It holds your records while it
   writes the readable and spreadsheet files, which cross-reference each other.
5. **Backups are kept in the database**: 6.5 MB each at ten years (0.7 MB at
   one year). The retention ladder keeps every backup from the last two days,
   one a day for a month and one a week for six months: with something changing
   in most three-hour slots of your day, that's about 60 backups, ~400 MB of
   the database at ten years (~40 MB at one year). That's storage you pay for
   on Railway. Off-site copies are separate.
6. **Insights over 52 weeks**: 180 / 233 ms on the server (R43). It's computed
   from your history on each request; fine for a page you open now and then.

## Checked against Phase 8's criterion 6

| Criterion | Result |
|---|---|
| Today, Overview, All tasks and an incremental sync at p95 under 150 ms on the server (ten years) | **Met.** These screens draw from the device's copy; what they ask the server for is the bootstrap (3.8 ms) and the incremental sync (8.2 ms). A new device's full sync is 223 ms; it isn't one of these, and happens once per device |
| Search under 200 ms | **Met:** 89.8 ms at p95 at the slowest (two words) |
| Insights, export and backup measured and reported | **Done** (above) |
| The first screen and the offline start in the browser on a throttled phone profile | **Measured** (above): 3.1 s and 1.8 s at ten years with the heavy backlog; 1.8 s and 0.9 s at one year |
| No query on the hot paths without a suitable index | **Met.** Every query above was checked with `EXPLAIN ANALYZE` on ten years; every synced table has an `updated_at` index except three holding a few rows each (routine groups, pauses, saved views), where reading the table is the right plan |

## Repeating it

```bash
createdb ashtasks_perf_10y
DATABASE_URL=postgres://…/ashtasks_perf_10y npm run seed:history -- --years 10
DATABASE_URL=postgres://…/ashtasks_perf_10y npm run measure -- --runs 20
npm run build
DATABASE_URL=postgres://…/ashtasks_perf_10y PORT=4320 STATIC_DIR=dist/client JOBS=off SESSION_SECRET=… BACKUP_ENCRYPTION_KEY=… node dist/server/index.mjs &
DATABASE_URL=postgres://…/ashtasks_perf_10y npm run measure:browser -- --url http://127.0.0.1:4320 --runs 5
```

The scripts sign in by making a session directly in the database and add a few
tasks and backups: use them only on a seeded copy, never on your account.
