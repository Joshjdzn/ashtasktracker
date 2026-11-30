# Architecture

> **Status: planned.** No application code exists yet. This file describes the
> layout Phase 0 creates and later phases fill in. It follows Specular's
> `ARCHITECTURE.md` conventions on purpose (see
> [docs/01](docs/01-ecosystem-audit.md)). Keep it current as code lands.

## What it is

One Node 22 process (TypeScript, ESM) runs:

- **The site:** server-rendered pages (Fastify, template strings), enhanced
  by small typed browser modules (`src/client/`, compiled by `tsc` to native
  ES modules: no framework, no bundler).
- **Background jobs:** routine materialisation and missed policies, the
  notification dispatcher, calendar sync and link propagation, backups, the
  trash purge. Each one runs under a Postgres advisory lock and is idempotent.

Postgres 16 holds everything, including attachments and backups. Railway runs it.

## Where things live (planned)

```
src/
  start.ts            entrypoint: preflight → migrate → snapshot → jobs → listen
  preflight.ts        checkConfig() + guardProcess(), imported first (Specular's pattern)
  config.ts           environment, read once; keys that Settings can change are read at call time
  time/               civil.ts (date arithmetic on strings), zone.ts (DST-safe resolve), logicalday.ts
  recurrence/         rule, expand, window, keys, policy, describe, parse, rrule: pure, no I/O (docs/05)
  capture/            the quick-add parser, duplicate check
  domain/             task state derivation and transitions, attention score, the view-filter AST compiler,
                      project progress and attention flags, capacity: business rules, pure where possible
  auth/               password (scrypt), totp, sessions, throttle, api tokens
  db/                 pool.ts (inTransaction), migrate.ts, migrations/NNN_name.sql, secrets.ts (seal/unseal),
                      one file of SQL per area: tasks.ts, routines.ts, people.ts, projects.ts, calendar.ts, …
  jobs/               runner.ts (lock + job_runs), materialize.ts, dispatch.ts, calendar-sync.ts,
                      links.ts, backup.ts, purge.ts
  notify/             compute.ts (intended notifications for a subject), service.ts (prefs, digest),
                      webpush.ts (RFC 8291/8292, from Ash Health), channels/
  calendar/           google/ (oauth, client, sync, writer), ics.ts (feed + import), capacity.ts
  ai/                 claude.ts (askClaude, modelFor), extract.ts (→ suggestions only)
  backup/             snapshot.ts, restore.ts, offsite.ts
  web/
    server.ts         buildApp(): hooks (origin check, auth gate, headers, CSP), routes, error page
    html.ts http.ts   esc/safeUrl/jsonForScript; localPath/safeDate/formText/toCsv (from Specular)
    shell.ts          what every page needs: nav counts, owner prefs, the logical day
    routes/           one module per area: registerX(app)
    pages/            one module per page: renderX(shell, data) → HTML
    components/       rows, tiles, chips, pickers, the task detail panel, timeline, board
    styles/           tokens.ts (copied verbatim from the ecosystem), one file per component
  client/             quickadd, palette, keys, dnd, outbox, undo, timer, push: browser ES modules
public/               sw.js, manifest.webmanifest, icons/, js/ (compiled client modules)
test/                 unit/, db/, e2e/, fixtures/, eval/
docs/                 the planning set (start at docs/02)
```

## Layer rules (Specular's, kept)

| Layer | Holds | Must not |
|---|---|---|
| `db/` | SQL and row ↔ object mapping | know about HTTP or HTML |
| `time/`, `recurrence/`, `capture/`, `domain/` | business rules, pure where possible | import from `web/` or `db/` |
| `web/routes/` | reading the request, validating, calling db and logic, choosing a page or redirect | build HTML by hand, hold rules a job also needs |
| `web/pages/`, `components/` | turning data into HTML | query the database |
| `jobs/` | scheduling and running background work | duplicate logic a route runs (share a function) |
| `client/` | progressive enhancement of server-rendered pages | be required to read or capture: pages work without it |

## Decisions

The trade-offs (rendering, relational schema, occurrences as rows, the
in-house recurrence engine, single tenant, sessions, jobs, attachments,
search, tests) are recorded in
[docs/07 §7.4](docs/07-constraints-credentials-decisions.md#74-architectural-decisions-and-trade-offs).
