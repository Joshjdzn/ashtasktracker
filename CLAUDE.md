# Working on this repository

`ash/tasks`: a personal responsibility management system, in the same
ecosystem as Specular (`joshjrath/ashspecular`) and Ash Health
(`joshjrath/ashhealthtracker`). It is **independent** of both: it has its own
database and shares no data with them.

**Status: planning complete, implementation not started.** The spec is in
[`docs/`](docs/). Read [docs/02](docs/02-product-requirements.md) (what),
[docs/05](docs/05-recurrence-engine.md) (the hardest part) and
[docs/08](docs/08-implementation-plan.md) (the current phase and its
acceptance criteria) before writing code. [ARCHITECTURE.md](ARCHITECTURE.md)
says where things go.

## Before you write code

- Work inside the current phase of docs/08. Meet its acceptance criteria, and
  don't build later phases' UI early. Do lay the foundations later phases
  need, as the schema already does.
- Read the code you're changing, and search for an existing helper before
  adding one. Helpers ported from Specular keep their names (`esc`, `safeUrl`,
  `safeHref`, `jsonForScript`, `localPath`, `refererPath`, `safeDate`,
  `formText`, `formId`, `toCsv`, `inTransaction`, `askClaude`, `modelFor`).
- Don't add a dependency the project already covers (docs/07 §7.2). No client
  framework, no ORM, no CSS framework.
- Don't change the visual identity. Tokens in `src/web/styles/tokens.ts` match
  the ecosystem exactly, and a test checks them.

## Rules that keep it safe (inherited from Specular, plus this app's own)

- Outside text goes into HTML through `esc()`. Links go through `safeUrl()`/`safeHref()`.
  Values in inline scripts go through `jsonForScript()`. CSV goes through `toCsv()`.
- A GET only reads. Changes are POSTs (form or `fetch`), refused when `Origin` is another site.
- Every route is behind the session unless added to the public list with a
  reason beside it. The *every route is behind sign-in* test must pass.
- SQL takes `$n` parameters only. Identifiers come from fixed lists. Saved
  views compile from the allow-listed filter AST, never from text.
- Validate at the route: `safeDate`, allow-lists, bounds tables, `.slice()` on free text.
- Writes that belong together go in `inTransaction()`. Each user action writes
  `activity_log` rows under one `batch_id`, so Undo is one step.
- Every job takes its advisory lock and is **idempotent**: running it twice
  changes nothing the second time. Prove it in the test.
- Times: store instants as `timestamptz`, civil dates as `date`. Resolve
  local times only through `time/zone.ts` (gaps shift forward, overlaps take
  the earlier instant). Never use `new Date('YYYY-MM-DD')` for a civil date.
- AI output becomes **suggestions** only, never direct changes.
- Never claim an external integration works until its manual checklist
  (docs/06 §6.9, docs/08) has passed and been recorded.
- Background failures are logged as `console.error("[area] what failed:", err)`.
  Never use `.catch(() => {})`.
- Read keys at call time (Settings changes them). Secrets are sealed at rest.
  A new environment variable goes in `.env.example` (a test checks).

## Product conventions

- Copy is plain, short and second person. Say what happened and what to do next.
  Dates M/D/YYYY, times with their zone. Missed is *"not done in its window"*, never *failed*.
- No scores, grades or streak-shaming. Overdue notifies once.
- Progressive disclosure: creation needs only a title, and empty fields hide behind *More*.
- Dark only, phone-first checks (390 px, 16 px gutters, no sideways scroll).
- Every user-visible change gets a *What's new* entry.

## Before you commit (once Phase 0 creates the scripts)

```bash
npm run typecheck     # strict: noUncheckedIndexedAccess, noUnused*, noImplicitReturns
npm test              # unit (node:test)
npm run test:db       # DATABASE_URL to a database named *_test
npm run test:e2e      # Playwright, phone and desktop widths
npm run build
```

Git: fetch and merge (never rebase) before pushing. Commit in logical steps,
with messages that say what changed and why.
