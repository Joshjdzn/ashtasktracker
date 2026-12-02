# Putting Ash Tasks into production: everything only you can do

One guide, in the order you'll need it: the repository, Railway, the database,
the variables and secrets, your address, off-site backups, notifications on
each device, Discord, the iPhone Shortcut, sharing from Android, Google
Calendar, AI (optional) and message drafts. Then [§14](#14-where-each-integration-stands)
says exactly how far each integration has been proven, and [§15](#15-record-the-checks)
is where you record the real-world checks.

**An integration is called working only once its real-world check has passed
and been recorded.** Until then this guide says what's been tested and against
what, and nothing more.

After setup, day-to-day running is [operations.md](operations.md); getting
data back is [recovery.md](recovery.md).

## 0. What it costs, and what it uses

| | Cost | What Ash Tasks uses |
|---|---|---|
| Railway (the server and its PostgreSQL) | Billed by what the service and database use; see Railway's pricing page for current rates | About 150 MB of memory idle; up to ~500 MB during the nightly backup and ~730 MB during an export with ten years of history (docs/performance.md). Database: 14 MB of data after a year, 83 MB after ten, plus the backups kept in it (~40 MB after a year, ~400 MB after ten) |
| Cloudflare R2 (off-site backups) | Billed by storage and requests; see Cloudflare's R2 pricing for current rates and the free allowance | One encrypted snapshot a night (0.7 MB after a year, 6.5 MB after ten), kept 90 days by default, plus each attachment once |
| Google Cloud (Calendar) | No charge for the Calendar API; no billing account needed | — |
| Anthropic (AI, optional, **off by default**) | Per token; worked out in §12 | Nothing unless you set it up **and** turn it on in Settings → AI |
| Discord, Web Push, the Shortcut | No charge | — |

No outside monitoring service is needed: Settings → Status shows what needs
you (operations.md).

## 1. The repository

Keep it **private** on GitHub: it holds no secrets (they live in Railway's
variables), but it's your personal system. Railway deploys from it.

1. If you're starting from a copy, make a private repository in your account
   and push `main` to it.
2. In GitHub → the repository → Settings → *Branches*, protect `main` if you
   like (CI runs `npm run verify`, the Postgres suites and the browser tests on
   every push: `.github/workflows/`).
3. Never commit `.env` files. `.gitignore` already leaves them out.

## 2. Railway: the service and its database

1. In Railway, **New project → Deploy from GitHub repo**, and choose the
   repository. `railway.json` tells Railway how to build (`npm run build`) and
   start it (`npm start`), and to check `/healthz` before sending traffic.
2. In the same project, **New → Database → PostgreSQL**. Ash Tasks needs its
   own database (not Specular's or Ash Health's).
3. In the service's **Variables**, set what §3 lists, with `DATABASE_URL` as a
   reference to the database (`${{Postgres.DATABASE_URL}}`).
4. Deploy. The first start runs the migrations, creates your account from
   `OWNER_EMAIL` and `OWNER_PASSWORD`, takes a first backup and starts the
   background jobs. The log ends with `[web] Ash Tasks on …`.

Railway's private network connects the service to its database, so
`PGSSL` stays empty. If you ever use a database over the internet, set
`PGSSL=verify`.

## 3. Variables and secrets

All are described in [.env.example](../.env.example) (a test checks every
variable the server reads is there). The server refuses to start, and says
why in its log, if a required one is missing or malformed.

| Variable | Value | Notes |
|---|---|---|
| `NODE_ENV` | `production` | |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | |
| `SESSION_SECRET` | `openssl rand -base64 48` | Seals secrets stored in the database. **Keep it; don't change it** unless it leaked (operations.md says what happens if you do) |
| `BACKUP_ENCRYPTION_KEY` | `openssl rand -base64 32` | Encrypts every backup. **Keep a copy in your password manager**: without it no backup can be read |
| `OWNER_EMAIL`, `OWNER_PASSWORD` | your sign-in | Used on the first start only; afterwards change the password in Settings |
| `PUBLIC_URL` | `https://tasks.example.com` | Your address (§4): links in notifications, Google's redirect, passkeys |
| `BACKUP_S3_*` | your bucket (§6) | All four of endpoint, bucket, access key and secret, or none |
| `BACKUP_S3_REGION`, `BACKUP_S3_PREFIX` | `auto`, `ash-tasks` | R2 uses `auto` |
| `BACKUP_OFFSITE_RETENTION_DAYS`, `BACKUP_OFFSITE_CLEANUP` | `90`, `on` | `dry-run` records what cleanup would delete and deletes nothing |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | from Google Cloud (§11) | Both or neither |
| `AI_PROVIDER` and `AI_*`, `ANTHROPIC_API_KEY` | only if you want AI (§12) | `AI_PROVIDER=off` (or unset) means no AI at all |
| `DEFAULT_TZ` | e.g. `America/New_York` | The zone new accounts and the background jobs use |
| `TRUST_PROXY_HOPS` | `1` on Railway | Only the proxies' `X-Forwarded-For` is believed |
| `JOBS` | leave unset (on) | `off` stops reminders, routines, backups and syncs |

Never set `GOOGLE_BASE_URL` or `OWNER_PASSWORD_RESET` in normal running: the
first points Google at the tests' stand-in (refused in production), the
second is for the lockout procedure in recovery.md.

## 4. Your address: domain and HTTPS

1. In the service's *Settings → Networking*, add a **custom domain**
   (e.g. `tasks.example.com`), and at your DNS provider add the CNAME Railway
   shows. Wait until Railway shows the certificate as issued.
2. Set `PUBLIC_URL` to `https://` + that domain and redeploy.

HTTPS is required: push, passkeys, the service worker (offline use) and secure
cookies only work over it, and in production the server sends HSTS. Push
subscriptions and passkeys belong to this address: if it ever changes, turn
push on again on each device and add your passkeys again.

## 5. First sign-in

1. Open your address, sign in with `OWNER_EMAIL` and `OWNER_PASSWORD`.
2. Set up two-step sign-in with your authenticator app, and **save the
   recovery codes** in your password manager.
3. Optional but recommended: Settings → Security → **Passkeys**: add one on
   your phone and one on your computer.
4. Check Settings → Status: *Backups* shows a first backup, and every job has
   run within a few minutes.

## 6. Off-site backups (Cloudflare R2): plan.md R1 and R29

Backups are kept in the database every three hours; the off-site copy is what
saves you if the database itself is lost. Until one has made the full round
trip below, **R1 stays open** and Ash Tasks isn't considered safe for daily use.

1. In Cloudflare → **R2** → *Create bucket* (e.g. `ash-tasks-backups`), private.
2. R2 → *Manage API tokens* → *Create API token* with **Object Read & Write**,
   limited to that bucket. Copy the access key ID, the secret, and the S3
   endpoint (`https://<account id>.r2.cloudflarestorage.com`).
3. In Railway set `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`,
   `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` (and keep
   `BACKUP_S3_REGION=auto`), and redeploy.
4. The copy runs nightly at 03:17 (your `DEFAULT_TZ`); to check now, Settings →
   Backups → **Back up now**, then wait for the next night or see Status.
5. **The round trip (R1, R29):** follow recovery.md's *drill*: download the
   newest off-site snapshot from the bucket, restore it into a fresh database
   (a second Railway Postgres, or one on your computer) with the same
   `BACKUP_ENCRYPTION_KEY`, and check your tasks and an attachment are there.
   Record it in §15.

Ash Tasks deletes off-site snapshots older than the retention itself, and the
attachment files nothing kept needs any more, so the bucket needs no lifecycle
rule. If you add one anyway, put it **only on `<prefix>/snapshots/`** and make
it longer than the retention: files under `<prefix>/files/` are uploaded once,
so a rule on the whole prefix would delete copies you still need.

## 7. Notifications on each device (R15)

All in **Settings → Notifications**: where each kind goes, quiet hours, the
agenda and review times, and escalation. Defaults: bell and push for
everything; Discord for escalations and problems; quiet 22:30–07:00.

| Device | Steps |
|---|---|
| **Desktop Chrome or Edge** | Open the app → Settings → Notifications → **Push** → **Turn on push here**, and allow notifications when asked. Installing it first (Settings → This device → **Install Ash Tasks**) is optional on a computer. |
| **Android (Chrome)** | Open the address → Settings → This device → **Install Ash Tasks** (or Chrome's menu → *Install app*). Open it from the home screen → Settings → Notifications → **Turn on push here** → *Allow*. |
| **iPhone or iPad (iOS 16.4 or later)** | In **Safari**, open the address → Share → **Add to Home Screen**. Open Ash Tasks **from the Home Screen icon** (push isn't offered in a Safari tab) → Settings → Notifications → **Turn on push here** → *Allow*. A Focus mode or the iPhone's notification settings for Ash Tasks can still silence it; check *Settings → Notifications → Ash Tasks* on the iPhone if one doesn't arrive. |

**Send a test** (under Push, and under Discord) sends one there. The history
(the bell → *Notifications*) shows what reached each device and why anything
didn't. If you later block notifications on a device, the push service tells
Ash Tasks, which turns that subscription off and shows it in Settings and
Status; turn it on again from that device.

## 8. Discord (R18)

1. In your Discord server, make a **private channel** (only you).
2. Channel → ⚙ **Edit Channel** → **Integrations** → **Webhooks** →
   **New Webhook** → name it *Ash Tasks* → **Copy Webhook URL**.
3. Ash Tasks → Settings → Notifications → **Discord** → paste → **Save** →
   **Send a test**.

The URL is stored sealed. Messages never ping anyone (mentions are off). If
the webhook is deleted, Ash Tasks stops using it and tells you in the app and
by push.

## 9. Capture from your iPhone: the Shortcut (R17)

1. Ash Tasks → Settings → **API tokens** → *New token*: name it
   *iPhone Shortcut*, scope **capture** only → copy the token (it's shown once).
2. On the iPhone, open **Shortcuts** → **+**:
   1. **Receive** *Text* and *URLs* from **Share Sheet**; *If there's no
      input*: **Ask For** *Text* (so Siri and the widget can use it too).
   2. **Get Contents of URL**:
      - URL: `https://<your address>/api/capture`
      - Method: **POST**
      - Headers: `Authorization` = `Bearer <your token>`
      - Request Body: **JSON**, with one field `text` (Text) = *Shortcut Input*
   3. **Get Dictionary Value** `task` → **Get Dictionary Value** `title`
      from it → **Show Notification** *Added: (title)*.
3. Name it **Add to Ash**. Share any text or link to it, or say *"Hey Siri,
   Add to Ash"*.

The line is read exactly like quick add (`call the bank tomorrow 3pm
@Mom`). A token with only *capture* can't read anything. Revoke it in Settings
and the Shortcut is refused from then on.

## 10. Share from Android (and desktop Chrome)

Once Ash Tasks is installed (§7), it appears in the **Share** menu of other
apps. The first line opens in quick add; the rest and the link go in the
task's notes. Check the title, then press Enter.

## 11. Google Calendar (Google Cloud): R34

What you'll make: a Google Cloud project with the Calendar API turned on, a
consent screen, and an OAuth client for a web application whose redirect
address is your Ash Tasks address. It takes about fifteen minutes. Nothing
here costs money: the Calendar API has no charge, and no billing account is
needed. Google renames these screens now and then; the names below were
current in late 2026, and older consoles call the consent screen "OAuth
consent screen" under *APIs & Services*.

**Before you start:** Ash Tasks deployed at its address over HTTPS, with
`PUBLIC_URL` set to it (§4), e.g. `https://tasks.example.com`. Google sends
you back to `PUBLIC_URL` + `/api/google/callback`, and pushes changes to
`PUBLIC_URL` + `/hooks/google/calendar`.

1. **A project.** Go to [console.cloud.google.com](https://console.cloud.google.com),
   open the project picker at the top, *New project*, name it `Ash Tasks`,
   *Create*, and make sure it's the selected project.
2. **The Calendar API.** *APIs & Services → Library*, search for *Google
   Calendar API*, open it, *Enable*.
3. **The consent screen** (*Google Auth Platform*, or *APIs & Services → OAuth
   consent screen*):
   - *Branding:* app name `Ash Tasks`, your email as the support and developer
     contact. Under *Authorized domains*, add your domain (for
     `https://tasks.example.com`, add `example.com`). Logo and links can stay
     empty.
   - *Audience:* **External** (an ordinary Google account can only choose
     External; a Google Workspace account may choose Internal, which keeps it
     to your organisation).
   - *Data access* (scopes): *Add or remove scopes*, then paste these three
     under *Manually add scopes*, and save:
     ```
     https://www.googleapis.com/auth/calendar.calendarlist.readonly
     https://www.googleapis.com/auth/calendar.events.readonly
     https://www.googleapis.com/auth/calendar.app.created
     ```
     They let Ash Tasks see your list of calendars, read their events, and
     manage only calendars it makes itself (its *Ash Tasks* calendar). It
     never asks for permission to change your other calendars or events (R36).
     If the console offers to add others, don't.
   - *Publishing status:* while it says **Testing**, add your Google address
     under *Test users*, or Google won't let you sign in. Testing is fine for a
     first try, but **Google expires the connection after 7 days in Testing**,
     so for daily use choose *Publish app* (**In production**). Ash Tasks isn't
     verified by Google, so when you connect, Google shows *Google hasn't
     verified this app*: choose *Advanced*, then *Go to Ash Tasks*. That's
     expected for an app only you use; verification is needed only if others
     will sign in.
4. **The OAuth client.** *Clients* (or *APIs & Services → Credentials*),
   *Create client* / *Create credentials → OAuth client ID*:
   - Application type: **Web application**; name: `Ash Tasks`.
   - *Authorized redirect URIs:* `https://tasks.example.com/api/google/callback`,
     with your own address: exactly `PUBLIC_URL` followed by
     `/api/google/callback`, no trailing slash. *Authorized JavaScript origins*
     can stay empty.
   - *Create*, then copy the **Client ID** (it ends in
     `.apps.googleusercontent.com`) and the **Client secret**. Keep the secret
     in your password manager.
5. **Ash Tasks.** In Railway set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
   to those two values and redeploy. If either is missing or the ID doesn't look
   like a Google client ID, the service won't start and its log says which.
6. **Connect.** In Ash Tasks: *Settings → Calendar → Connect Google Calendar*.
   Enter a code from your authenticator app, sign in at Google, and leave all
   three permissions ticked. You come back to *Google Calendar is connected*;
   your main calendar is synced, and Ash Tasks has made a calendar called
   *Ash Tasks* in your Google Calendar for time blocks. Choose any other
   calendars to sync (and which count as busy), then *Update now*.
7. **Push updates.** With an HTTPS address, Ash Tasks asks Google to tell it
   when a calendar changes, so your edits arrive within a minute or two. If
   Google refuses (the address isn't reachable from the internet, or its
   certificate isn't valid), the calendar's row in Settings says *Push updates
   aren't on*, and Ash Tasks checks every 10 minutes instead.

**Taking access back:** *Settings → Calendar → Disconnect* revokes it at
Google and deletes the keys here. You can also remove it from your Google
account ([myaccount.google.com/permissions](https://myaccount.google.com/permissions));
Ash Tasks then shows *Reconnect* within a sync. The *Ash Tasks* calendar stays
in Google Calendar until you delete it there.

**If something goes wrong**

| You see | Why, and what to do |
|---|---|
| Google says `redirect_uri_mismatch` | The redirect URI in the OAuth client isn't exactly `PUBLIC_URL` + `/api/google/callback` (check https, the domain, no trailing slash). |
| Google says access is blocked, or `access_denied` | In Testing, your address isn't a test user. Add it, or publish the app. |
| *Google didn't give the access Ash Tasks needs* | A permission was unticked at Google. Connect again and leave all three ticked. |
| *Reconnect Google Calendar* about a week after connecting | The consent screen is still in Testing (7-day expiry). Publish it, then connect again: nothing is duplicated. |
| *Google refused: …accessNotConfigured…* | The Calendar API isn't enabled in this project (step 2). |
| *Google Calendar isn't set up on this server yet* | `GOOGLE_CLIENT_ID` or `GOOGLE_CLIENT_SECRET` isn't set on the running service. |

**The real-account checklist (R34).** Until each line below has passed and
been recorded (§15), Google Calendar stays labelled *Beta*:

1. Connect and choose calendars; for 30 days, the events here match Google's
   for those calendars (spot-check a week each time you look).
2. An edit in Google arrives within 2 minutes with push, and within 10 with
   polling (try with `PUBLIC_URL` unset on a copy, or note the time without push).
3. Moving one repeat of a weekly event in Google moves only the tasks tied to
   that repeat.
4. A task set to *ask* asks once per move (one question, one notice).
5. Time blocks round-trip: made here (appears in the *Ash Tasks* calendar),
   moved here (moves there), moved in Google (moves here), deleted in Google
   (gone here, the task stays).
6. Removing Ash Tasks' access in your Google account shows *Reconnect* within
   one sync, and connecting again carries on without duplicates.
7. With the service stopped for two hours while you change things in Google,
   starting it again catches up without duplicates.
8. A forced full resync keeps every task's link. In Railway's database
   console run `UPDATE calendars SET sync_token = NULL, dirty_at = now() WHERE source = 'google';`
   (the next sync lists everything again, the same path Google's *410* takes),
   then check the tasks tied to appointments still show them.

## 12. AI (optional, off by default): R40

Ash Tasks works fully without AI: Today's order, suggestions, reading pasted
text and the common questions all use rules on your device. AI only adds two
things, and only when you press their button: **Read with AI** on Capture text
(for messier writing than the rules read), and **Ask with AI** for a question
the rules don't know. Nothing calls it on a schedule, so it can't spend money
on its own. **It stays off until you do both of these:** set it up for the
server, and turn it on for yourself in Settings → AI after reading what's
sent. Paid AI is never turned on automatically.

**What it can cost.** Prices are Anthropic's per million tokens (November
2026; check the Claude Console's pricing page before you rely on them). Thinking
is billed as output; `AI_EFFORT` (low by default) sets how much it thinks, so
lower effort means fewer output tokens. The app caps each request in code:
*Read with AI* sends at most `AI_MAX_INPUT_CHARS` (12,000 characters, about
3,000 tokens) plus its instructions, and gets back at most
`AI_MAX_OUTPUT_TOKENS` (4,000); *Ask with AI* runs at most 4 rounds of up to
4,000 output tokens each and stops once its input passes 60,000 tokens (so at
most about 80,000 input tokens, counting the round that crosses the line).

| Model (`AI_MODEL`) | Input / output, per million tokens | Read with AI, at most | Ask with AI, at most | A month at the default limit (300 requests), all at the most |
|---|---|---|---|---|
| Claude Opus 5.5 (`claude-opus-5-5`, the default) | $4 / $20 | ~$0.10 | ~$0.64 | up to ~$190 |
| Claude Sonnet 5.5 (`claude-sonnet-5-5`) | $2 / $10 | ~$0.05 | ~$0.32 | up to ~$96 |
| Claude Haiku 5.5 (`claude-haiku-5-5`) | $0.10 / $0.50 | under $0.01 | ~$0.02 | up to ~$5 |

The right-hand column is the ceiling, if every request used its maximum: real
requests are much smaller (a question usually needs one or two short rounds),
but no real-provider cost has been measured yet; the R40 check below measures
it. **Set a monthly spend limit in the Claude Console** (its billing page): it's
the hard stop whatever the app does. `AI_DAILY_LIMIT` (20) and
`AI_MONTHLY_LIMIT` (300) cap the requests; lower them to lower the ceiling.

**Turn it on for the server**

1. In the Claude Console (console.anthropic.com), make an API key for this
   app, and set the monthly spend limit.
2. In Railway → your service → Variables, add:
   - `AI_PROVIDER` = `anthropic`
   - `ANTHROPIC_API_KEY` = the key (a secret: only here, never in a file)
   - optionally `AI_DAILY_LIMIT` (20) and `AI_MONTHLY_LIMIT` (300) requests,
     `AI_MODEL` (`claude-opus-5-5`), `AI_EFFORT` (`low`), `AI_TIMEOUT_MS`
     (45000), `AI_MAX_INPUT_CHARS` (12000), `AI_MAX_OUTPUT_TOKENS` (4000).
3. Redeploy. A missing key or a bad limit stops the start with a message
   saying what to fix.

**Turn it on for you:** Settings → AI shows what's sent for each use and to
whom; tick that you understand, then *Turn AI on*. It shows your requests
today and this month. At a limit, AI stops and the rules answer.

**What's sent:** for Read with AI, the pasted text and today's date and time;
nothing else (matching names to your people and finding duplicates happens on
your device). For Ask with AI, your question and today's date, then the
records it looks up: task titles, dates and status, project names, the names
and roles of people on a task, appointment titles and times, free time; never
descriptions, notes, attachments, contact details or passwords. Requests go
to Anthropic's API under your key.

**The real-provider check (R40).** AI stays *unverified* until this is done:

1. With the variables set in a terminal (never committed), run the capture
   evaluation once against the real model:
   ```bash
   AI_PROVIDER=anthropic ANTHROPIC_API_KEY=… npm run eval:capture -- --yes
   ```
   It sends the test messages in `test/fixtures/capture-eval.ts` (made-up
   messages, nothing of yours) and prints **precision and recall separately**
   for the AI and for the rules side by side, commitments first, then lists
   each disagreement. The target is 90% precision; a missed or wrong
   commitment matters most. Then run it on the held-out set (the messages the
   rules were never tuned on, `--held-out`) and record both: the tuned set's
   result is not a measure of how it does on messages it hasn't seen. It costs
   one request per message, at the prices above.
2. In the app: paste a real message on Capture text, press *Read with AI*,
   check the proposals and the *read by AI* note; ask a question the rules
   don't know on Ask, check its links; turn AI off and confirm both buttons
   are gone.
3. After a week of use, read Settings → AI's request count against the
   Console's usage page, and record the real cost per request in §15.

## 13. Message drafts (texts, WhatsApp, email)

When you nudge someone or follow up, Ash Tasks drafts the message and offers
**Open in Messages** (`sms:`), **Open in WhatsApp** (`wa.me`), **Email**
(`mailto:`) or **Copy**, using the contact details on their person page.
Nothing is sent by Ash Tasks: your phone's app opens with the text in it, and
you send it. No setup is needed. The real-world check: on your iPhone and
Android phone, open a follow-up for someone with a phone number and an email,
try each button, and record that the right app opened with the text filled in
(§15).

## 14. Where each integration stands

Five levels, each needing the one before: **implemented**; **tested locally**
(automated tests in this repository, on both databases where it touches
one); **tested against a stand-in** (a fake of the outside service, or an
independent implementation of its protocol); **verified against the real
service** (its check in this guide, passed and recorded in §15); **ready for
production** (verified, and nothing open in plan.md's register for it).

| Integration | Implemented | Tested locally | Against a stand-in | Verified for real | Ready for production |
|---|---|---|---|---|---|
| Railway (build, start, health check) | Yes (`railway.json`, `/healthz`) | Yes: the production build in the browser tests; `npm start` | — | **No**: not yet deployed | No, until §2–§5 are done |
| PostgreSQL | Yes | Yes: every suite on PostgreSQL 16, locally and in CI | — | **No**: Railway's database not yet used | No, until deployed |
| Domain and HTTPS | Yes (secure cookies, HSTS in production) | Partly: cookie and header rules tested; HTTPS itself needs a real address | — | **No** | No, until §4 |
| Off-site backups (R2) | Yes | Yes: SigV4 against a reference vector; uploads, retention and cleanup | Yes: a fake S3 bucket (`test/fake-bucket.ts`), including restore with attachments into a new database | **No** (R1, R29 open) | **No: a launch blocker** until the round trip in §6 passes |
| Web Push: desktop and Android | Yes | Yes | Yes: a mock push service; messages decrypted by independent implementations (`http_ece`, `jose`) (R22) | **No** (R15 open) | No, until §7 is recorded |
| Web Push: iPhone (Home Screen app) | Yes | Yes (same code) | Yes (same) | **No** (R15 open) | No, until §7 is recorded |
| Discord | Yes | Yes | Yes: a mock webhook | **No** (R18 open) | No, until §8 is recorded |
| iPhone Shortcut (capture API, tokens) | Yes | Yes: the API, scopes, retries and revocation | — (the Shortcut app itself can't be simulated) | **No** (R17 open) | No, until §9 is recorded |
| Share from Android | Yes (share target) | Yes: the share page in the browser tests | — | **No** | No, until tried on your phone |
| Google Calendar | Yes (labelled *Beta*) | Yes | Yes: a fake Google server, in the API suites and the browser tests | **No** (R34 open) | No: stays *Beta* until §11's checklist is recorded |
| Calendar subscriptions (ICS addresses) | Yes | Yes, including address pinning (R37) | Yes: stand-in feeds | **No** | No, until one real feed has been subscribed to |
| Your private calendar address (ICS out) | Yes | Yes | — | **No** | No, until a calendar app has subscribed to it |
| Passkeys | Yes (R14) | Yes | Yes: a software authenticator in the API suites, Chromium's virtual authenticator in the browser tests | **No**: not yet on a real iPhone, Android phone or Mac | No, until added and used on your devices |
| AI (Anthropic) | Yes, **off by default** | Yes | Yes: a fake provider; the evaluation harness | **No** (R40 open) | No: *unverified* until §12's check |
| Message drafts | Yes | Yes: the links built for each app | — | **No** | No, until §13 is tried on your phones |

Nothing in the right-hand two columns is filled in yet, because none of these
checks can be done without your accounts and devices. That's expected; it's
what §15 is for.

## 15. Record the checks

Copy this into a PR comment (or keep it with your notes), filled in. Then
update plan.md's register and the table above.

| Check (plan.md) | Device / browser | Date | Result |
|---|---|---|---|
| Deployed: §2–§5 done, Settings → Status says *Everything is working* | Railway | | |
| R1, R29: an off-site backup is uploaded, downloaded, decrypted and restored into a new database, with an attachment | Settings → Backups, recovery.md drill | | |
| R15: a reminder arrives within 60 s (set one 2 minutes ahead; note when it fires and when it arrives) | Desktop Chrome | | |
| R15: the same | Android Chrome (installed) | | |
| R15: the same | iPhone (Home Screen app) | | |
| R15: the same | Discord | | |
| R15: **Done** on the Android notification completes the task (check it's ticked in the app, with Undo) | Android | | |
| R17: the Shortcut adds a task from the share sheet; after revoking the token it's refused | iPhone | | |
| R18: a test reaches the Discord channel; deleting the webhook shows *Discord stopped accepting messages* in the app | Discord | | |
| Share from another app on Android: the shared text lands in quick add | Android | | |
| Passkeys: added and used to sign in on each device | iPhone, Android, computer | | |
| R34 #1–#8: Google Calendar's real-account checklist (§11), one row each | Your Google account | | |
| A real ICS feed subscribed; your private calendar address added to a calendar app | Calendar apps | | |
| R40: `npm run eval:capture -- --yes`: precision and recall for the AI and the rules, tuned and held-out sets | Terminal | | |
| R40: Read with AI and Ask with AI work in the app, and the buttons go when AI is turned off; real cost per request after a week | Desktop and phone | | |
| Message drafts open the right app with the text | iPhone, Android | | |
