# Running Ash Tasks: what needs you, and what looks after itself

For the person who runs the server (you). Setting it up the first time is
[production.md](production.md); getting data back is
[recovery.md](recovery.md). This is the day-to-day: where to look, what fixes
itself, what doesn't, and how to update safely. It needs no outside
monitoring service and costs nothing extra.

## Where to look

1. **Settings → Status** in the app. Backups and their age, off-site copies,
   every background job (when it last finished, and what a failed run said),
   Google Calendar and calendar subscriptions, notifications that couldn't be
   delivered, and AI requests that failed. Anything that needs you is marked
   **Needs you**, says what to do and links to where you fix it; the sidebar's
   Settings shows **!** while anything does. Most days it says *Everything is
   working*.
2. **Railway's logs** for the service, when Status points at the server itself.
   Lines start with where they come from: `[api]`, `[jobs]`, `[backup]`,
   `[auth]`, `[outbox]`, `[db]`, `[health]`. Errors name the route and the
   kind of error, never the values involved (no task text, tokens or
   passwords; ARCHITECTURE.md D86).
3. **`/healthz`** answers `{"ok":true,"version":…}` when the server is up and
   can reach its database, and 503 otherwise. Railway uses it before sending
   traffic to a new deployment (`railway.json`), and you can open it any time.

## What looks after itself, and what needs you

| What happens | What it does by itself | What you do | Where you see it |
|---|---|---|---|
| The server restarts or redeploys | Runs any new migrations and takes a backup before it accepts requests; background jobs carry on; a job run the restart cut off is picked up again at the next minute (jobs are idempotent: nothing happens twice). Devices keep working offline meanwhile and send their changes after | Nothing | — |
| A background job fails | Records what went wrong and tries again after 15 minutes (minute jobs simply run again the next minute) | If Status still shows it after an hour, read the message there; usually it names the cause (a bucket's credentials, Google) | Status → Background jobs |
| The database is unreachable | `/healthz` answers 503; Railway stops sending traffic to a new deployment. Devices keep working from their own copy and send changes when it's back | Check the Postgres service on Railway | Railway, `/healthz` |
| No backup for six hours | — | Check Status → Background jobs → Backups for the error; Settings → Backups → **Back up now** | Status → Backups |
| Off-site copies stop | Tried again each night | Check `BACKUP_S3_*` and the bucket; the message says what the bucket answered. See recovery.md "Off-site copy says there's been no copy for two days" | Status → Off-site copies, Settings → Backups |
| Google asks you to connect again | Stops calling Google for that account | Settings → Calendar → **Connect** | Status → Connections |
| A calendar subscription can't refresh | Tried again on the next refresh | Check the address still works; replace it if it moved | Status → Connections |
| Push stops on a device | That device stops getting push (the rest are unaffected) | Turn push on again on that device (Settings → Notifications) | Status → Notifications |
| Discord deliveries fail | Retried; a webhook Discord says is gone is marked broken and not used again | Check the webhook in Discord; set it again (Settings → Notifications) | Status → Notifications |
| AI requests fail | The rules answer instead (nothing waits on AI) | Nothing, unless it keeps happening: check the key and limits (Settings → AI) | Status → AI |
| A device is lost | — | Settings → Devices → **Sign out everywhere and turn off access** | — |
| Storage grows | Old backups are pruned to the retention ladder each night; the trash is emptied after 30 days | Nothing at personal scale; docs/performance.md shows the sizes after one, five and ten years | Railway's database metrics |

## Updating Ash Tasks

**Deploying.** Push to the branch Railway deploys. Railway builds
(`npm run build`), then starts it (`npm start`): migrations run, a backup is
taken (so there is always a copy from just before the update), the jobs start
and the server listens; Railway switches traffic to it once `/healthz`
answers. If the new version fails to start, the old one keeps serving.

**Migrations are append-only and only add things** (tables, columns,
indexes). So the previous version of the code still runs against the newer
database, and going back is safe.

**Rolling back.** In Railway, open the service's deployments and redeploy the
previous one. Your data stays as it is. If the problem was in your *data*
(something changed that shouldn't have), restore a backup instead:
Settings → Backups (recovery.md "Today went badly wrong"). A backup made by a
newer version can't be restored by an older one: the restore says so and
changes nothing; update first.

**Before a big update:** Settings → Backups → **Back up now**, and pin it. If
you've set up off-site copies, check Status shows the last copy is recent.

## Updating dependencies

Monthly is plenty for a personal app; sooner for a security advisory.

1. `npm outdated` to see what's behind; `npm audit` for advisories.
2. Update one group at a time (`npm install name@version`). **Take versions
   that have been out for at least two weeks** (a new release can be pulled or
   compromised); `npm view name time` shows when each came out.
3. `npm run verify` (types, lint, tests, build), then the same tests on
   Postgres (`TEST_DATABASE_URL=… npm test`) and `npm run test:e2e`.
4. Deploy, then check Settings → Status and sign in on your phone.

Major versions (React, Fastify, `pg`, Vite, zod) get their own update with the
release notes read first. The database layer already runs each connection's
queries in turn itself, so `pg` 9's removal of its internal queue doesn't
affect it.

## Changing secrets

**`BACKUP_ENCRYPTION_KEY`**: don't, unless it leaked. Backups made with the
old key need the old key to restore (each file names its key). If you must:
keep the old key in your password manager, set the new one, take a backup and
pin it.

**`SESSION_SECRET`**: only if it leaked. It seals secrets stored in the
database; it doesn't sign sessions, so nobody is signed out. After a change:

| What was sealed with it | What happens | What you do |
|---|---|---|
| Your authenticator app's secret | Codes from the app aren't accepted (sign-in doesn't fail: it asks for another way) | Sign in with a recovery code or a passkey, then Settings → Security → **Move to a new authenticator app** |
| Google Calendar's sign-in | Syncing stops; Status shows it | Settings → Calendar → **Connect** again |
| Calendar subscription addresses, the Discord webhook | They stop; Status shows them | Enter them again |
| The push key | A new one is made; each device is asked to turn push on again | Turn push on again on each device |
| The key devices use to seal changes made while signed out | A new one is made; changes a device sealed with the old key can't be opened, and the device says so | Nothing (it only matters if a device was signed out with changes waiting) |

**`OWNER_PASSWORD`**: changing the variable alone does nothing after the
first start. To reset your password from Railway, see recovery.md "I can't
sign in at all".

## What to check now and then

- **Every few months:** the backup drill in recovery.md (download a backup,
  restore it into a fresh database, check it). Off-site copies are only proven
  by getting one back.
- **After an update:** Settings → Status, and the What's new page.
- **If anything is marked Needs you for more than a day:** follow its text; if
  it doesn't make sense, Railway's logs at that time have the detail.
