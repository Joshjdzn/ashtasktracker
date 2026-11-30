# ash/tasks

A personal responsibility management system: one place for one-off tasks,
routines, chores, projects, appointments, commitments to and from other
people, follow-ups, maintenance and long-term goals. It's built to be trusted
for years, and fast enough to use without thinking.

It belongs to the same ecosystem as **Specular** (the studio board) and
**Ash Health**: the same dark shell, typefaces, stack and engineering rules.
It's an **independent** application with its own database. It is not an
extension of Specular's My Day.

## Status

**Planning complete; implementation not started.** The documents below are
the specification. Building begins with Phase 0 once the open questions in
[docs/07 §7.8](docs/07-constraints-credentials-decisions.md#78-open-questions-for-you)
are answered, or their recommended defaults accepted.

## The plan

| | Document | What's in it |
|---|---|---|
| 1 | [Ecosystem audit](docs/01-ecosystem-audit.md) | What Specular and Ash Health use: design tokens, components, stack, auth, conventions; what's reused and where this project diverges |
| 2 | [Product requirements](docs/02-product-requirements.md) | Principles, scenarios, the task model and states, every functional requirement (with IDs), non-functional requirements |
| 3 | [Information architecture](docs/03-information-architecture.md) | Sitemap and URLs, the sidebar, every page, the task detail panel, keyboard shortcuts, progressive disclosure, copy |
| 4 | [Data model](docs/04-data-model.md) + [schema-draft.sql](docs/schema-draft.sql) + [schema-checks.sql](docs/schema-checks.sql) | 45 tables, the ER diagram and key decisions, **validated on Postgres 16** (31/31 checks, plus a concurrency race) |
| 5 | [Recurrence engine](docs/05-recurrence-engine.md) | Rules, expansion, DST, windows, the logical day, missed policies, edits, pauses, 38 edge cases, the test strategy, your routines as rules |
| 6 | [Calendar and notifications](docs/06-calendar-and-notifications.md) | Google Calendar sync (read, blocks, relative tasks), conflicts and workload, ICS, the notification outbox and dispatcher, Web Push |
| 7 | [Constraints, credentials, decisions](docs/07-constraints-credentials-decisions.md) | What's needed from you and when, dependencies, platform limits, trade-offs, the security model, backups, open questions |
| 8 | [Implementation plan](docs/08-implementation-plan.md) | Nine phases, each with scope and testable acceptance criteria |
| 9 | [Challenges and additional features](docs/09-challenges-and-additional-features.md) | Requirements pushed back on, overlooked use cases, features worth adding |

For anyone (or any agent) changing the code: [CLAUDE.md](CLAUDE.md) and
[ARCHITECTURE.md](ARCHITECTURE.md).

## Stack (planned)

Node 22 · TypeScript (strict) · Fastify 5 · Postgres 16 (`pg`, raw SQL,
additive migrations) · zod · node-cron · server-rendered pages + small typed
browser modules · PWA with Web Push · Railway. These are the same choices as
Specular. Each divergence is justified in [docs/01 §1.10](docs/01-ecosystem-audit.md#110-where-this-project-deliberately-diverges-and-why).
