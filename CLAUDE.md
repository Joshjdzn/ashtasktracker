# Working on Ash Tasks

A personal life management system in the SCALE Media / Specular / Ash Health
ecosystem, with its own database. It's single-user, but every root row is
scoped by `user_id`.

Read [docs/plan.md](docs/plan.md) (current phase, acceptance criteria) and the
part of [ARCHITECTURE.md](ARCHITECTURE.md) you're touching before changing
anything. The product rules are in [docs/product.md](docs/product.md); the
recurrence contract is in [docs/recurrence.md](docs/recurrence.md).

## Before you change anything

1. Read the code you're changing, its callers and its tests. Search for an existing helper first.
2. Find the one place a rule lives and change it there:
   - dates, zones, the logical day: `shared/time/`
   - environment variables: `server/config.ts` (and `.env.example`; a test checks)
   - validation: zod schemas, via `parse()` in `server/http.ts`
   - authentication and access: `server/auth/`
   - history and undo: `server/activity/`
   - UI pieces: `client/src/components/ui.tsx`; tokens: `client/src/styles/tokens.css` (SCALE's values; don't change them here)
3. Work inside the current phase. Lay foundations later phases need, but don't ship their screens early.
4. Keep changes to what was asked. No drive-by redesigns or reformatting.

## Rules that keep it safe

- **Every API route** starts with `requireUser` (or `requireToken` with a
  scope), unless it's on the public list in `server/app.ts` with a reason
  beside it. The guard test asks every route as a stranger.
- **Every query is scoped by `user_id`**, taken from the request's user, never from the body.
- SQL uses `$n` parameters only. Identifiers come from fixed lists.
- Validate input with zod through `parse()`. Throw `HttpError` (`badRequest`,
  `notFound`, `forbidden`, `conflict`) for anything the person should see.
- Changes that belong together run in `db.tx()`. Each user action writes its
  history under one `batch_id`, so Undo is one step. Undo never overwrites a field changed since.
- Every background job is idempotent and runs under its advisory lock. Prove it in a test.
- Times: instants are `timestamptz`, civil dates are `date` or `'YYYY-MM-DD'`
  strings. Resolve local times only through `shared/time/zone.ts`, never `new Date('YYYY-MM-DD')`.
- Secrets are sealed at rest (`server/crypto/seal.ts`). Backups are encrypted
  with `BACKUP_ENCRYPTION_KEY`. Never log secrets, tokens or task contents at error level.
- AI output becomes suggestions only. Calendar sync changes to your plan follow each link's setting.
- Never call an external integration working until its real-world check (docs/plan.md) has passed and been recorded.
- The client calls the server only through `api()` / `useSave()` in `client/src/api.ts`, and handles every promise (lint enforces it).

## Product conventions

- Copy is plain, short and second person. Say what happened and what to do next.
  A miss is "not done in its window", never "failed". No scores or streak-shaming.
- Progressive disclosure: creating needs only a title. Empty fields hide behind *More*.
- Phone first: check every screen at 390 px (no sideways scroll, 44 px targets).
- Dark only, SCALE tokens, Inter + Bricolage Grotesque (self-hosted), lucide icons.
- Every user-visible change gets an entry at the top of `shared/changelog.ts` (What's new).

## Before you push

```bash
npm run verify                                   # typecheck, lint (0 warnings), tests, build
TEST_DATABASE_URL=postgres://…_test npm test     # the same suites on real Postgres
npm run test:e2e                                 # Playwright, phone and desktop
```

Fix what they report rather than suppressing it (no `eslint-disable`,
`@ts-ignore` or `as any` to pass a check). Migrations are append-only and
additive. Update ARCHITECTURE.md when you move something. Git: fetch and merge
(never rebase); commit in logical steps whose messages say what changed and why.
