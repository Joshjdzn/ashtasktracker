# Ash Tasks

A personal life management system: one place for tasks, routines, chores,
projects, appointments, messages to answer, promises to people and requests
from them, follow-ups, maintenance and long-term goals. It's built to be
trusted for years, and to be simple to use every day.

It belongs to the same ecosystem as **SCALE Media**, **Specular** and **Ash
Health**: the same look, stack and engineering rules. It's an independent
application with its own database.

## Documents

| | |
|---|---|
| [docs/product.md](docs/product.md) | What it does: principles, scenarios, the task model, Today's lanes, Communications, capture, routines, people, projects, calendar, reviews, navigation |
| [docs/recurrence.md](docs/recurrence.md) | The recurrence engine: rules, DST, windows, goals and measures, missed policies, edits, 45 edge cases |
| [docs/plan.md](docs/plan.md) | Decisions made, what still needs you, the nine phases and their acceptance criteria, and the register of everything deferred or open |
| [docs/production.md](docs/production.md) | Putting it into production: the repository, Railway, the database, variables and secrets, your address, off-site backups, push on each device, Discord, the iPhone Shortcut, sharing from Android, Google Calendar, AI and its costs; how far each integration is proven, and the real-world checks to record |
| [docs/accessibility.md](docs/accessibility.md) | Every major screen on a computer and a phone: what axe, the keyboard and a touch-target check found, what was fixed, and what's left |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How it's built and why: React vs server-rendered, the design system, data, offline sync, undo, jobs, calendar, notifications, backups, security |
| [docs/schema.sql](docs/schema.sql) | The target data model (54 tables), checked by [schema-checks.sql](docs/schema-checks.sql) (65 checks) |
| [CLAUDE.md](CLAUDE.md) | Working rules for anyone (or any agent) changing the code |

## Status

- **Phases 0–6 are built and approved** (Phase 6 conditionally, its conditions met):
  - sign-in with mandatory two-step verification, devices, API tokens,
    conflict-safe undo, background jobs, encrypted backups;
  - tasks, capture (bulk too) and offline sync;
  - routines, Today and Communications;
  - the Overview, End of day, Focus, recorded time, notifications (in the
    app, Web Push, Discord), sharing from other apps;
  - people and their notes, the commitments ledger, Nudge, important dates,
    projects with honest progress, areas and their reviews;
  - project List, Board and Timeline views, templates and recurring
    projects, your own fields, files, the weekly review, contact details and
    drafted follow-ups, project health thresholds, the whole commitment
    history.
  - the calendar (Day, Week, Month, Agenda), appointments and the tasks tied
    to them, time blocks, capacity with your own hours, calendar reminders,
    ICS subscriptions and a private feed, and Google Calendar (*Beta* until
    its real-account check, plan.md R34).
- **Phase 7 is built and awaiting your review:** what to do first and why
  (*Your day* on Today, the Overview, the morning agenda), scheduling help
  (*Find time*, deadline and project risk), one suggestions system (accept,
  dismiss, snooze, feedback), *Capture text* (pasted messages into reviewed
  proposals, by rules, offline), *Ask*, *Insights*, and the weekly review's
  summary and suggestions. AI is optional and off: built and tested against a
  stand-in, not yet verified against the real provider (plan.md R40).
- **Results:** per acceptance criterion in
  [docs/plan.md](docs/plan.md#phase-7-intelligence-and-automation),
  which also tracks everything deferred or still open (§4).
- **What you set up yourself:** [docs/production.md](docs/production.md); running it: [docs/operations.md](docs/operations.md).

## Running it

```bash
npm install
npm run dev            # API on :8787 + Vite on :5173, embedded database in ./data (no Postgres needed)
npm run verify         # typecheck, lint, tests, build: what CI runs
npm run test:e2e       # Playwright against a production build (phone and desktop widths)
TEST_DATABASE_URL=postgres://…/ashtasks_test npm test    # the suites on a real PostgreSQL
```

Locally, with nothing configured, the first start creates the account
`owner@example.com` / `change-me-locally` and asks you to set up two-factor
sign-in. Deployment settings are in [.env.example](.env.example) and
ARCHITECTURE.md §14.

## Stack

Node 22 · TypeScript (strict) · React 19 · Vite · TanStack Query ·
react-router · Fastify 5 · PostgreSQL 16 (PGlite locally and in tests) · zod ·
vitest · Playwright · Railway.
