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
| [docs/plan.md](docs/plan.md) | Decisions made, what still needs you, the nine phases and their acceptance criteria |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How it's built and why: React vs server-rendered, the design system, data, offline sync, undo, jobs, calendar, notifications, backups, security |
| [docs/schema.sql](docs/schema.sql) | The target data model (47 tables), checked by [schema-checks.sql](docs/schema-checks.sql) (56 checks) |
| [CLAUDE.md](CLAUDE.md) | Working rules for anyone (or any agent) changing the code |

## Status

**Phase 0 (Foundation) is built and verified:** sign-in with mandatory two-step
verification, devices, API tokens, conflict-safe undo, background jobs,
encrypted backups with restore and an off-site uploader, and the app shell in
the ecosystem's design on desktop and phone, installable and usable offline.
Results per acceptance criterion are in [docs/plan.md](docs/plan.md#phase-0-foundation).
**Next: Phase 1:** tasks, capture (including bulk) and offline sync.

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
