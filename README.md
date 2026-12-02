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
| [docs/operations.md](docs/operations.md) | Running it: Settings → Status, what fixes itself and what needs you, updating, rolling back, dependencies, changing secrets |
| [docs/performance.md](docs/performance.md) | Measured on one, five and ten years of history: what was slow, what was changed, what still grows |
| [docs/accessibility.md](docs/accessibility.md) | Every major screen on a computer and a phone: what axe, the keyboard and a touch-target check found, what was fixed, and what's left |
| [docs/release.md](docs/release.md) | The release report after Phase 8: the go/no-go and the three launch checks, what was proven and how, what's open, and what comes from real use |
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
- **Phase 7 is built and approved** (12/2): what to do first and why,
  scheduling help, one suggestions system, *Capture text*, *Ask*, *Insights*
  and the weekly review's summary. AI is optional and off: tested against a
  stand-in, not yet against the real provider (plan.md R40).
- **Phase 8, the last planned phase, is built and awaiting your review:** a
  security review of the whole app, passkeys, a complete export, backup and
  recovery tests, performance on ten years of history, accessibility, one
  production guide, Settings → Status, and a full-week test.
  **[docs/release.md](docs/release.md) has the go/no-go: not
  production-ready until three launch checks pass** (deploy; the off-site
  backup round trip; notifications on your devices).
- **Results:** per acceptance criterion in
  [docs/plan.md](docs/plan.md#phase-8-final-security-review-and-production-readiness),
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
