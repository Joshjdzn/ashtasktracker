# Release report: Ash Tasks after Phase 8

The last planned phase is done. This report gathers what Phase 8 set out to
prove, what was proven and how, what's still open, and whether Ash Tasks is
ready to rely on. Written 2 December 2026, on branch
`claude/fervent-ramanujan-fymldd`.

## The decision

**Not production-ready today. Go once three launch checks pass.**

The application is complete for its planned scope, and nothing found in review
or testing stands in the way: no critical or high security finding is open,
and every automated suite passes on both databases, on desktop and phone. But
three things can only be checked once Ash Tasks is deployed with your accounts
and devices, and they decide whether you can trust it with your days:

| Launch blocker | Why it blocks | How to clear it | About |
|---|---|---|---|
| **Deploy it** (production.md §2–§5) | Nothing below can be checked before it runs at its address | Railway, the database, the variables, the domain; first sign-in; Settings → Status says *Everything is working* | an hour |
| **R1 and R29: the off-site backup round trip** | Without it, a lost server or database could mean lost data; it's the one recovery path not yet seen working for real (your brief: keep it open until it's done) | production.md §6, then the drill in recovery.md: upload, download, decrypt and restore into a new database, with an attachment | 30 minutes |
| **R15: notifications on the devices you'll rely on** | Reminders are how Ash Tasks reaches you; until one arrives on your phone, a missed reminder could go unnoticed | production.md §7: a reminder arrives within 60 s on each device you use, and Done on an Android notification completes the task | 20 minutes |

Everything else that's open is either **optional** (it stays off, *Beta* or
*unverified* until you check it, and the app works without it) or an
**enhancement** for real use. Both lists are below.

When the three checks pass and are recorded (production.md §15), Ash Tasks is
ready for daily use: update the register (R1, R15, R29) and this section.

## What Phase 8 set out to do, and the result

The acceptance criteria are in [plan.md](plan.md), Phase 8.

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | Security review of the whole application | ✅ No critical or high finding open | [security-review.md](security-review.md): 51 findings (0 critical, 3 high, 16 medium, 22 low, 10 info); every high fixed; 2 medium and 1 low mitigated, 3 info accepted, each with its reason. Every fix has a test that replays the attack (`test/security.test.ts`, `test/passkeys.test.ts`, `test/notify.test.ts`, `test/recovery.test.ts`). `npm audit`: 0 known vulnerabilities |
| 2 | Web Push reviewed separately (R22) | ✅ As a separate review, **not an independent audit** | A separate reviewer against RFC 8291, 8188, 8292 and 8030; every message decrypted by `http_ece` and every VAPID token verified by `jose` in CI (`test/notify.test.ts`) |
| 3 | Passkeys (R14) | ✅ (real devices: a setup check) | `test/passkeys.test.ts` (several, named, last used, removed; refused: unknown, expired, reused, cross-account challenges, replays, a counter going back, a wrong origin, no user verification, another account's or a removed passkey; recovery without any passkey); `e2e/passkeys.spec.ts` with Chromium's virtual authenticator, desktop and phone |
| 4 | Export (R30) | ✅ | `test/export.test.ts`: every user table exported or listed with its reason (a new table fails the test), checksums verified and a changed, missing or extra file caught, no credentials, attachments byte for byte, readable files |
| 5 | Backup and recovery | ✅ in tests; **R1 open for real** | `test/recovery.test.ts` (a fresh database from the off-site copy, attachments byte for byte; damaged, truncated, empty and wrongly keyed files change nothing; interrupted backup and restore; a backup taken while working; an older backup into a newer schema; offline devices after a restore; missing attachment files), `test/google.test.ts` (calendars after a restore, no duplicates), `test/offsite-cleanup.test.ts` (retention never deletes a file still needed). [recovery.md](recovery.md) walks through it |
| 6 | Performance on 1, 5 and 10 years | ✅ | [performance.md](performance.md): at ten years, bootstrap 3.8 ms and incremental sync 8.2 ms at p95, search 89.8 ms at p95 at the slowest; Insights, export, backup and restore measured; the first screen and offline start measured on a throttled phone |
| 7 | Accessibility | ✅ | [accessibility.md](accessibility.md): axe (WCAG 2.2 A and AA) finds nothing on 32 screens, desktop and phone (`e2e/a11y.spec.ts`); keyboard focus and dialogs; every control on a phone at least 44 px, with the exceptions listed |
| 8 | Production guide | ✅ | [production.md](production.md) §14: every integration on the five levels, with evidence; nothing marked verified for real |
| 9 | Operations | ✅ | Settings → Status (`test/status.test.ts`); `/healthz` checks the database; a job interrupted by a restart runs again, once (`test/jobs.test.ts`); [operations.md](operations.md) says what needs you |
| 10 | A full week | ✅ on both databases; the browser covers a whole day | `test/week.test.ts`: seven days with the real jobs every 15 minutes, two devices, offline edits and a conflict, push and Discord (failing, then gone), a Shortcut capture retried, and a restore on Thursday, on PGlite and PostgreSQL 16. In the browser, `e2e/workday.spec.ts` runs a whole day on desktop and phone, and the other specs cover offline use, two devices at once, notifications and failures; **a seven-day run in the browser wasn't built** (the jobs' week is proven on the server) |
| 11 | Capture samples (R41) | ✅ | `test/capture-samples.test.ts`, `test/capture-heldout.test.ts`: kept only by your choice, on the device only, redacted, listed and deleted for good; precision and recall reported apart, commitments first |

## The automated tests

Run on the final code, in this container (4 cores, PostgreSQL 16.15, Node
22, Chromium):

| Suite | Result |
|---|---|
| `npm run verify` (typecheck, lint with 0 warnings, unit and API tests on PGlite, the production build) | **Passed**: typecheck and lint clean; 777 tests passed in 44 files (1 skipped: the cross-process job test, which needs PostgreSQL); the build |
| The same suites on PostgreSQL 16 (`TEST_DATABASE_URL`) | **Passed**: 778 tests in 44 files, including the cross-process job test |
| Playwright, desktop and phone (`npm run test:e2e`) | **Passed**: 77 tests (setup, then desktop and phone), including axe on 32 screens with no findings |
| CI on GitHub (the same three, on every push) | **Passed** on the last code commit (`d28cfc8`): typecheck, lint, the tests on embedded PostgreSQL and on PostgreSQL 16, the build and the browser tests ([run 46828541245](https://github.com/joshjrath/ashtasktracker/actions/runs/46828541245)) |

During this last stretch the browser suite, the phone checks and the
screenshots found real problems, all fixed (axe, the phone layout checks and
`test/ask.test.ts` now catch most of them): a person's name nested inside a row's button on Waiting
On and Commitments, list items inside list items in *What to do first*, a
high-priority task's ! drawn on a line of its own on every list, a long reason
line widening a phone page, Month view's days with no rows around them, and
Ask saying "Waiting -1 days" for something handed off after midnight.

## Security

Summarised from [security-review.md](security-review.md). Four separate
reviewers (separate agent sessions of the same AI system that wrote the code,
given the code and a threat model but not the author's conclusions) reviewed
sign-in and sessions; data access, injection and attachments; outbound
connections, OAuth, backups, offline data, AI and dependencies; and Web Push.
Every finding was demonstrated against the running app or marked *from code*,
fixed by the author with a test, and re-checked.

**This was not an independent audit.** No human security firm or third party
has reviewed Ash Tasks. If you ever want that assurance, it's a paid step to
add later, and your call.

Open, by decision: AUTH-4's remainder and EXT-4 (medium, mitigated), EXT-6's
remainder (low, mitigated), DATA-9, EXT-9 and EXT-10 (info, accepted), each
with its reason in the review.

## Performance

From [performance.md](performance.md), measured on made-up histories of one,
five and ten years (ten years: 25,000 tasks, about 44,000 routine
occurrences, 14,500 calendar events; 83 MB in the database).

| At ten years | p50 | p95 |
|---|---|---|
| Opening the app (bootstrap) | 1.9 ms | 3.8 ms |
| Incremental sync | 4.6 ms | 8.2 ms |
| Search (slowest: two words) | 65.9 ms | 89.8 ms |
| Adding a task | 10.4 ms | 11.7 ms |
| A new device's first full sync (6.2 MB) | 160 ms | 223 ms |
| Insights: 8 weeks / 52 weeks | 71 / 178 ms | 93 / 233 ms |
| Export / nightly backup | 5.8 s / 3.6 s | |

In the browser on a phone profile (CPU slowed 4×) with ten years and a heavy
backlog: a new device's first screen 3.1 s, reopening 2.7 s, Today 1.0 s,
All tasks 1.5 s, search 0.24 s; offline start 1.8 s. On a computer: 1.0 s,
0.9 s, 0.27 s, 0.45 s, 0.09 s.

## Accessibility

From [accessibility.md](accessibility.md). Over four passes (the later ones
with more data on screen) axe reported nine rules, three critical and six
serious; all were fixed, and it now finds nothing of any impact on 32
screens on either size, with a small seeded dataset and with the whole
suite's data. A touch-target
check at 390 px raised every control that stands on its own to 44 px on a
phone; the exceptions (links inside sentences, chips that are a second way to
the same place, checkboxes inside 44 px labels, calendar events sized by
their length) are listed with reasons. Not done: a screen-reader pass with
VoiceOver and TalkBack.

## Screenshots

The browser suite saves screenshots of the screens it walks through to
`test-results/` on each run. A set of the main screens (Today, Overview, the
calendar's week, Waiting On, Commitments, Insights, Settings → Status and →
Security) on desktop and phone, taken from the final run's data, accompanies
this report.

## External services: where each stands

From [production.md](production.md) §14. Every integration is implemented and
tested locally; most are tested against a stand-in. **None is verified against
the real service yet**, because each needs your accounts or devices.

| Integration | Stand-in tested | Verified for real | Launch blocker? |
|---|---|---|---|
| Railway, PostgreSQL, domain and HTTPS | (production build in the browser suite; every suite on PostgreSQL 16) | No | **Yes**: deploy first |
| Off-site backups (R2) | Yes (fake bucket, restore with attachments) | No (R1, R29) | **Yes** |
| Web Push: desktop, Android, iPhone | Yes (mock push service; independent decryption) | No (R15) | **Yes**, on the devices you'll rely on |
| Discord | Yes (mock webhook) | No (R18) | No: optional |
| iPhone Shortcut | API tested; the Shortcut app can't be simulated | No (R17) | No: optional |
| Share from Android | Share page tested | No | No: optional |
| Google Calendar | Yes (fake Google) | No (R34) | No: stays *Beta* until checked |
| Calendar subscriptions and your private calendar address | Yes (stand-in feeds) | No | No: optional |
| Passkeys | Yes (software and virtual authenticators) | No | No: the password with a code always works |
| AI (Anthropic) | Yes (fake provider) | No (R40) | No: **off by default**, *unverified* until §12's check; never turned on by itself |
| Message drafts | Links tested | No | No |

## Known limitations (not blockers)

- **Capture by rules misses casual commitments.** On text it hadn't seen, it
  found half of the commitments (50% recall, 72.7% precision on the third
  held-out batch). Everything it proposes goes through the review screen, so a
  miss means adding it yourself, never a wrong change. Your own samples (R41)
  are how this improves.
- **R44:** something done between midnight and 4 AM can be counted a day late
  in a few places (a project's quiet days, an area's last review, Waiting On's
  day count, Insights' per-day figures). Never wrong by more than a day, and
  never a wrong action.
- **Big jobs need memory.** At ten years, an export peaks at about 730 MB and a
  restore at about 1 GB ([performance.md](performance.md)); give the Railway
  service room for that as the years add up. At one year it's a fraction of it.
- **A new device's first sync** with ten years of history takes about 3 s on a
  mid-range phone; after that it opens from its own copy.
- **No screen-reader pass yet** (VoiceOver, TalkBack).
- **Notifications in production** (R38): planned, de-duplicated and tested; how
  they feel day to day is for real use.
- **Suggestion thresholds** (R42) are first guesses, kept as they are until real
  use says otherwise (your decision).

## Enhancements for later (from real use)

Kept apart from the blockers, in the order they're likely to matter:

1. Finish R44: pass the day's rollover to the remaining day counts.
2. Improve capture rules from your own samples, then a fresh held-out batch.
3. Tune suggestion thresholds from the feedback you give (R42).
4. A screen-reader pass, and fixes from it.
5. A daily notification cap with a digest (R16), if volume ever becomes noise.
6. Google write access (R36) stays out of scope unless you decide otherwise.

## Deploying, backing up and recovering

- **Deploying:** [production.md](production.md), in order (§1–§5 to run it,
  §6 for off-site backups, §7 for notifications; the rest is optional), then
  record each check in §15.
- **Running it:** [operations.md](operations.md): Settings → Status first;
  what looks after itself and what needs you; updating, rolling back,
  dependencies and changing secrets.
- **Recovering:** [recovery.md](recovery.md): restoring a backup, a lost
  server or database, a lost phone, a lost authenticator app, a forgotten
  password.

## The register

Everything moved, refined or left open across the phases is in
[plan.md](plan.md) §4. Open now: R1, R15, R17, R18, R29, R34, R38, R40 (all
need your accounts or devices), R41 (stays open for real use), R44. Decided
not now: R16, R36, R39, R42.
