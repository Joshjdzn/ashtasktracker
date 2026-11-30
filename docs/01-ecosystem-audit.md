# 1 · Ecosystem audit — what exists, and what this project inherits

Inspected on 11/30/2026 from the default branches of the two sibling projects.
The other repositories on the account (`newimdb`, `tv-note`, `roof-finder`,
`buddy`, the scriptwriter tools…) were not inspected. Their names suggest
nothing this project needs. Say so if one of them should inform the design.

| Repository | What it is | Relevance |
|---|---|---|
| **`joshjrath/ashspecular`** | *Specular*: a Discord intake bot plus "the board", the studio's workflow website. It holds **My Day**, Tasks, Recurring, Calendar and Focus. | The **primary reference**: stack, conventions, design system and security model. Its My Day is the feature this project must *not* recreate. |
| **`joshjrath/ashhealthtracker`** | *Ash Health*: a personal health dashboard, "in the same dark style as the Specular dashboard". | The **second reference**: Web Push, the notification service, backups, the service worker, the upload tokens behind the iOS Shortcuts ingest, and the `ash/health` wordmark. |

The two apps share one visual identity (identical CSS tokens) but differ in
architecture. This project follows Specular's architecture, because it is the
more mature and type-safe of the two and a relational task system fits it.
It borrows Ash Health's personal-app infrastructure.

---

## 1.1 Design language

Both apps declare the same tokens on `:root`. Ash Health's stylesheet opens
with *"Ash Health — the same dark shell as the Specular dashboard."* This
project copies them verbatim.

```css
:root {
  color-scheme: dark;
  --shell: #0B0B0D; --rail: #151518; --card: #18181C; --dark: #222228;
  --sunk: #222227; --raised: #2C2C33; --line: #34343B; --grid: #26262C;
  --ink: #F3F3F5; --ink2: #BDBDC6; --ink3: #94949E; --dim: #82828C;
  --ring: rgba(255,255,255,.3);
  --salmon: #F2A79C; --yellow: #F3E96C; --late: #F2685E; --warn: #EE9A55; --ok: #56C990;
  --r: 26px; --r2: 20px;
  --display: "Bricolage Grotesque", ui-sans-serif, system-ui, sans-serif;
  --ui: "Archivo", ui-sans-serif, -apple-system, system-ui, sans-serif;
}
```

**The idea, in Specular's own words:** *"A dark shell holding blocks of flat
colour. Each card is a solid field with a big radius, and the loud ones —
salmon, yellow — carry black text… Bricolage Grotesque states the facts: the
title, the counts, the names of things. Archivo does the working text under it."*

| Element | Convention |
|---|---|
| Shell | Near-black `--shell`, with a 250px sticky left rail whose content sits in a rounded `--rail` panel (`--r` radius) |
| Cards (`.panel`) | `--card` charcoal, 26px radius, `24px 26px` padding, no borders. *(The PNGs in Specular's `docs/` show older white cards; the current CSS is charcoal.)* |
| Stat tiles (`.stats`/`.stat`) | Four across: **salmon**, **yellow**, charcoal and dark, with black text on the loud two. Big Bricolage number, then a small uppercase letter-spaced label. A zero dims to 40%. |
| Accent semantics | salmon = active / first attention; yellow = today / primary action; `--late` red-coral = late; `--warn` orange; `--ok` green; success text `#7EE2B8`, error text `#FF8A80`, links `#9FDDF4` |
| Category colours | Specular: `--lf #4A5CD4`, `--rd #CE7118`, `--gm #35986A`, `--bt #AC63C8`. Here they become the default palette for **Areas**. |
| Typography | Archivo 400–700 at `14px/1.55` for UI; Bricolage Grotesque 600/700/800 for headings and numbers, with negative tracking (`-0.03em` to `-0.045em`) and `tabular-nums` for counts |
| Labels | 10–11px, weight 700, `letter-spacing: .14em–.18em`, uppercase, `--ink3` or `#7E7E88` |
| Shapes | 26px cards, 16px nav pills, 10–14px controls, 999px chips and buttons |
| Wordmark | Ash Health: `ash<span>/health</span>`, with the span in salmon. Here: **`ash/tasks`**. |
| Theme | Dark only (`color-scheme: dark`, `theme-color #0B0B0D`). There is no light theme in the ecosystem. |
| Motion | Minimal, with a `prefers-reduced-motion: reduce` block. `@media (hover: none)` reveals hover-only controls on touch. |

## 1.2 Spacing, layout and responsive patterns

- `.shell { grid-template-columns: 250px minmax(0, 1fr) }`. It uses
  `minmax(0,…)` on purpose, so wide children can't push the page sideways.
- Main breakpoint **760px**, with a secondary one at 1000–1250px for multi-column grids.
- **On a phone:** *"Not a shrunken desktop."* The rail becomes a horizontally
  scrolling strip of pills across the top, rows drop to one column, and charts
  keep their size and scroll sideways. 16px gutters, no sideways page scroll.
- The rail collapses with the **`[`** key, remembered per browser in `localStorage`.
- Pages keep their scroll position across form posts (sessionStorage, for 20 s).

## 1.3 Reusable UI components (Specular `src/web/page.ts`, `styles.ts`)

| Component | What this project uses it for |
|---|---|
| `layout()` + sidebar with per-item counts, section headers (`aside h3`), a search box and a Settings link at the bottom | The app frame. Counts on Inbox, Today, Waiting On. |
| `RAIL_ITEMS`: sidebar entries that can be switched off in Settings | The basis of **customizable navigation** (extended with ordering and pinning) |
| `pageHeader(title, extra)`: big Bricolage title with the date and time on the right | Every page header |
| `.stats` tiles | The Overview's attention tiles |
| `dayLoads()`: "the week ahead" load bars | Workload visualisation (Today, Upcoming, Calendar) |
| `bell()` + badge, with notices | The in-app notification centre |
| `.mtoast` with **Undo** | The universal undo toast |
| Timer bar (green, live clock, Stop / ✓ Done) and "one running timer" | Time tracking and Focus mode |
| Row with a ✓ circle button, ▶ timer, ✎ edit and snooze menu | The task row (extended for keyboard focus) |
| `.dgroups` pill filters and "Show switches" | View filters, Upcoming grouping |
| Settings "like a phone" (`.setmenu` grid, then sub-pages), `.keycard` connection cards | Settings, Integrations, API keys |
| "What should I do next?" and the 15 min / 30 min / 1 hr / 2 hrs fit | Focus mode's next-task picker (re-implemented over this data model) |

## 1.4 Technology stack

| | Specular (`ashspecular`) | Ash Health (`ashhealthtracker`) | **This project** |
|---|---|---|---|
| Runtime | Node ≥ 22, ESM | Node ≥ 20, ESM | **Node 22 LTS, ESM** |
| Language | TypeScript, strict (+`noUncheckedIndexedAccess`, `noUnused*`, `noImplicitReturns`) | Plain JS | **TypeScript, same `tsconfig` flags** |
| HTTP | Fastify 5, `@fastify/cookie`, `@fastify/formbody` | Hand-written `node:http` | **Fastify 5 + the same plugins** |
| Rendering | Server-rendered template strings, no client framework, inline JS | Client-rendered vanilla JS views | **Server-rendered** + small typed client modules (see §1.9) |
| Validation | zod 4 | Hand-written | **zod 4** |
| Database | Postgres, `pg`, raw parameterised SQL, relational | Postgres JSONB documents, with a JSON-file fallback | **Postgres 16, `pg`, raw SQL, relational** |
| Jobs | `node-cron` 4, in process | `setInterval` in process | **`node-cron` + Postgres advisory locks** |
| AI | `@anthropic-ai/sdk`, `askClaude()` + `modelFor(feature)` | `@anthropic-ai/sdk` | **Same pattern** |
| Tests | Custom `scripts/test-rules.ts` harness + `test:db` against real Postgres | `node --test` | **`node:test` (via `tsx`) + a DB suite against real Postgres + Playwright E2E** |
| CI | GitHub Actions: typecheck, rules, build, db (Postgres 16 service) | none seen | **Same as Specular, plus E2E** |
| Hosting | Railway (Nixpacks), restart on failure, migrations at start | Railway, `/healthz` health check | **Railway, its own service and its own database** |

## 1.5 Database architecture

- **Specular:** relational, with one SQL file per area in `src/db/`. Numbered
  migrations `NNN_name.sql` run at start, each in a transaction, recorded in
  `schema_migrations`. They are **additive only** (`IF NOT EXISTS`, data fixes
  that cope with existing rows) and an applied one is never edited.
  `inTransaction()` handles multi-step writes. Instants are stored as
  `timestamptz` (UTC). Civil dates are `YYYY-MM-DD` strings in the org zone.
  Settings live in `app_settings` (key/value, secrets sealed with `SESSION_SECRET`).
- **Ash Health:** document-style JSONB tables (`days`, `meta`, `items`,
  `snapshots`). That suits one-row-per-day health logs, but it **does not suit**
  a many-to-many task graph (tasks ↔ people ↔ projects ↔ events ↔ dependencies).
  This project does not follow it.

## 1.6 Authentication systems

| | Specular | Ash Health | **This project** |
|---|---|---|---|
| Identity | One shared password, no accounts | One password | **One owner**, with a password **and TOTP** (see 07) |
| Password storage | scrypt + salt (`board_password`); env var until set | scrypt; `APP_PASSWORD` until set | scrypt |
| Session | Stateless HMAC cookie `specular_session`, 30 days, generation + epoch for "sign out everywhere" | HMAC cookie `ash_session`; secret auto-generated and kept in the DB | **Server-side `sessions` table** (lists and revokes single devices), cookie `ash_tasks_session` |
| Throttling | 10 / 15 min per IP, 200 / 15 min total, persisted | `limiter()` | Same rules as Specular |
| CSRF | POSTs with a foreign `Origin` refused; `SameSite=Lax` | — | Same |
| Machine access | ICS feed key | **Upload tokens** for the iOS Shortcuts ingest | **Scoped API tokens** (capture via Shortcuts, backups) |
| Recovery | — | `PASSWORD_RESET=1` env escape hatch | Same escape hatch |
| Test | *"Every route is behind the sign-in"* | server.test.js | Same test |

## 1.7 Coding conventions (from Specular's `CLAUDE.md` and `ARCHITECTURE.md`)

Adopted as-is in this repo's [`CLAUDE.md`](../CLAUDE.md):

- **Layers:** `db/` (SQL only) → domain logic (pure) → `web/routes` (HTTP) →
  `web/pages` (HTML). Pages never query, and routes never hold business rules a job also needs.
- **Escape at output:** `esc()`, `safeUrl()`/`safeHref()`, `jsonForScript()`, `toCsv()`.
- **A GET only reads.** Every change is a POST (or a JSON `fetch` POST).
- **Redirect only via `localPath()`/`refererPath()`.**
- **Never put request text into SQL.** Use `$n` parameters, and pick identifiers from fixed lists.
- **Validate at the route:** `safeDate`, allow-lists, bounds tables, `.slice()` on free text.
- **Background work logs its failures** as `console.error("[area] …", err)`.
  Never `.catch(() => {})`.
- **Read keys at call time**, because Settings changes them while running.
- **Copy:** plain, short, second person. Say what happened and what to do next.
  Dates M/D/YYYY, and times with their zone.
- **Every user-visible change** gets a *What's new* entry.
- **Git:** fetch and merge, never rebase. Commit in logical steps.

## 1.8 What My Day already does, and why this is different

Specular's My Day is **work-capacity tooling for the studio**: VO estimates,
batch groups, End my day, Do ahead, timers and "What should I do next?". Its
tasks (`tasks` table) are flat to-dos from Discord `#tasks`. They have a single
`person`, one `due`, a `repeat` enum (daily, weekdays, weekly, biweekly,
monthly) that *opens the next copy on completion*, and no project, area or
dependency model.

This project is **not** an extension of it, and shares **no data** with it.
Three ideas from it are worth keeping, re-implemented independently:

1. **A logical day that doesn't end at midnight** (End my day, past-midnight
   grace). Here it becomes a configurable *day rollover* (see 05 §5.9).
2. **"Finishing one late opens the next upcoming one, never a backlog."** Here
   it generalises into per-routine *missed-occurrence policies*.
3. **Estimates plus a one-timer model → "what fits in the next 30 minutes".**

Specular also shows what to avoid: it has **two separate recurrence systems**
(task `repeat` and channel batches), each with its own edge-case handling.
This project has **one engine** for everything that recurs.

## 1.9 Reuse map

Sharing code across three repos through a package would add versioning work
for little gain. Small, stable modules are **copied and adapted**, with a
header comment naming their origin. Design tokens are copied verbatim.

| Take from | Module | Becomes |
|---|---|---|
| Specular | `web/html.ts` (`esc`, `safeUrl`, `safeHref`, `jsonForScript`) | `src/web/html.ts` (unchanged) |
| Specular | `web/http.ts` (`localPath`, `refererPath`, `safeDate`, `formText`, `formId`, `toCsv`, `originIsThisBoard`, `wantsJson`) | `src/web/http.ts` |
| Specular | `db/pool.ts` (`inTransaction`), `db/migrate.ts` | `src/db/pool.ts`, `src/db/migrate.ts` |
| Specular | `web/auth.ts` (scrypt, throttling) | `src/auth/`, with server-side sessions and TOTP added |
| Specular | `db/keys.ts` `seal`/`unseal` | `src/db/secrets.ts`, for Google tokens and API keys |
| Specular | `parse/derive.ts` `offsetFor`/`instantIn` (resolved twice for DST) | The zone layer of the recurrence engine, `src/time/zone.ts` |
| Specular | `network/analytics.ts` Google OAuth (offline access, consent prompt) | `src/calendar/google/oauth.ts` |
| Specular | `web/ics.ts` calendar feed with its own key | `src/calendar/ics.ts` (export feed) |
| Specular | `ai/claude.ts` `askClaude()`/`modelFor()` | `src/ai/claude.ts` |
| Specular | `styles.ts` shell, rail, panel, stats, toast, bell, timer bar | `src/web/styles/*.ts`, split by component |
| Ash Health | `server/webpush.mjs` (RFC 8291/8292, no dependency) | `src/notify/webpush.ts` |
| Ash Health | `server/notify.mjs` `emit()` semantics (key, fingerprint, cooldown, quiet hours, digest modes) | `src/notify/service.ts`, on Postgres |
| Ash Health | `server/backup.mjs` (dedupe by hash, retention ladder, back-up-before-restore) | `src/backup/` |
| Ash Health | `sw.js` (push + `notificationclick`) | `public/sw.js`, plus app-shell caching and an offline outbox |
| Ash Health | Upload tokens for iOS Shortcuts | `api_tokens`, used for Siri / Shortcuts capture |

## 1.10 Where this project deliberately diverges, and why

| Divergence | Why |
|---|---|
| **Typed client modules** (compiled by `tsc` to native ES modules, still no framework and no bundler) | This project needs drag-and-drop time blocking, Kanban, a command palette, keyboard list navigation and an offline outbox. Specular's inline `<script>` strings don't scale to that. Pages stay server-rendered, and the modules enhance them. |
| **Server-side sessions** instead of stateless cookies | This app holds personal life data (people, appointments). You need to see and revoke each signed-in device. |
| **TOTP second factor** | Same reason. One password alone is the ecosystem's weakest point. |
| **`node:test`** instead of a custom harness | Built in, already used by Ash Health, with standard reporting and filtering. |
| **`pg_trgm` and full-text search** | Global search and duplicate detection need fuzzy matching. Both are standard Postgres extensions. |
| **Separate Railway service, database and secrets** | The brief asks for data isolation from the other sites. |
