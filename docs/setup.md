# Setting up Ash Tasks: what only you can do

What to configure outside the code, in the order you'll need it, and the
real-world checks that close the open criteria (plan.md R1, R15, R17, R18,
R29 and, for Google Calendar, R34).
Record each check in the table at the end. An integration is called working
only once its check has passed.

## 1. Deploy, with its address

1. **Railway:** a service from this repository (`railway.json` builds and
   starts it) and a PostgreSQL database. Set these variables (all are
   described in [.env.example](../.env.example) and ARCHITECTURE.md §14):

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | from Railway's Postgres (a reference variable) |
   | `SESSION_SECRET` | `openssl rand -base64 48`; keep it, it unlocks the sealed secrets |
   | `BACKUP_ENCRYPTION_KEY` | `openssl rand -base64 32`; keep it in your password manager (plan.md §2 #3) |
   | `OWNER_EMAIL`, `OWNER_PASSWORD` | your sign-in (first start only) |
   | `PUBLIC_URL` | the address you'll use, e.g. `https://tasks.example.com` |
   | `JOBS` | leave unset (on). Reminders, routines and backups need it. |
   | `BACKUP_S3_*` | your bucket (plan.md §2 #2), for R1 |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | your Google OAuth client, for Google Calendar (§6) |

   Never set `GOOGLE_BASE_URL` here: it points Google's addresses at the
   tests' stand-in, and the app refuses to start with it in production.

   Ash Tasks keeps off-site snapshots for `BACKUP_OFFSITE_RETENTION_DAYS`
   (90 by default) and removes older ones and the attachment files nothing
   kept needs any more itself, so the bucket needs no lifecycle rule. If you
   add one anyway, put it **only on `<your BACKUP_S3_PREFIX>/snapshots/`** and
   make it longer than the retention: attachment files under `<prefix>/files/`
   are each uploaded once, so a rule on the whole prefix would delete copies
   you still need. To watch the cleanup before trusting it, set
   `BACKUP_OFFSITE_CLEANUP=dry-run` for a while: Settings → Backups shows what
   each run would have deleted, and why it kept the rest.

2. **The address:** add a custom domain in Railway, point a CNAME at it, and
   wait for its certificate. Push only works over HTTPS. Its subscriptions
   belong to this address: if it changes, turn push on again on each device.
3. Sign in, set up two-step verification, and check Settings → Backups shows a
   snapshot.

## 2. Notifications on each device

All in **Settings → Notifications**. Choose where each kind goes, quiet hours,
the agenda and review times, and escalation. Defaults: bell and push for
everything; Discord for escalations and problems; quiet 22:30–07:00.

| Device | Steps |
|---|---|
| **Desktop Chrome or Edge** | Open the app → Settings → Notifications → **Push** → **Turn on push here**, and allow notifications when asked. Installing it first (Settings → This device → **Install Ash Tasks**) is optional on a computer. |
| **Android (Chrome)** | Open the address → Settings → This device → **Install Ash Tasks** (or Chrome's menu → *Install app*). Open it from the home screen → Settings → Notifications → **Turn on push here** → *Allow*. |
| **iPhone or iPad (iOS 16.4+)** | In **Safari**, open the address → Share → **Add to Home Screen**. Open Ash Tasks **from the Home Screen** (push isn't offered inside Safari) → Settings → Notifications → **Turn on push here** → *Allow*. |

**Send a test** (under Push, and under Discord) sends one there. The history
(the bell → *Notifications*) shows what reached each device and Discord, and
why anything didn't.

If you later block notifications in the browser or phone settings, that
device stops receiving. The push service tells Ash Tasks, which switches the
subscription off and says so in Settings. Turn it on again from that device.

## 3. Discord

1. In your Discord server, make a **private channel** (only you).
2. Channel → ⚙ **Edit Channel** → **Integrations** → **Webhooks** →
   **New Webhook** → name it *Ash Tasks* → **Copy Webhook URL**.
3. Ash Tasks → Settings → Notifications → **Discord** → paste → **Save** →
   **Send a test**.

The URL is stored sealed. Messages never ping anyone (mentions are off). If
the webhook is deleted, Ash Tasks stops using it and tells you in the app and
by push.

## 4. Capture from your iPhone (the Shortcut)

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

## 5. Share from Android (and desktop Chrome)

Once Ash Tasks is installed (§2), it appears in the **Share** menu of other
apps. The first line opens in quick add; the rest and the link go in the
task's notes. Check the title, then press Enter.

## 6. Google Calendar (Google Cloud)

What you'll make: a Google Cloud project with the Calendar API turned on, a
consent screen, and an OAuth client for a web application whose redirect
address is your Ash Tasks address. It takes about fifteen minutes. Nothing
here costs money: the Calendar API has no charge, and no billing account is
needed. Google renames these screens now and then; the names below were
current in late 2026, and older consoles call the consent screen "OAuth
consent screen" under *APIs & Services*.

**Before you start:** Ash Tasks deployed at its address over HTTPS, with
`PUBLIC_URL` set to it (§1), e.g. `https://tasks.example.com`. Google sends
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
     never asks for permission to change your other calendars or events. If
     the console offers to add others, don't.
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
been recorded (§7), Google Calendar stays labelled *Beta*:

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

## 7. Record the checks

Copy this into a PR comment (or keep it with your notes), filled in:

| Check (plan.md) | Device / browser | Date | Result |
|---|---|---|---|
| R15: a reminder arrives within 60 s (set one 2 minutes ahead; note when it fires and when it arrives) | Desktop Chrome | | |
| R15: the same | Android Chrome (installed) | | |
| R15: the same | iPhone (Home Screen app) | | |
| R15: the same | Discord | | |
| R15: **Done** on the Android notification completes the task (check it's ticked in the app, with Undo) | Android | | |
| R17: the Shortcut adds a task from the share sheet; after revoking the token it's refused | iPhone | | |
| R18: a test reaches the Discord channel; deleting the webhook shows *Discord stopped accepting messages* in the app | Discord | | |
| R1: an off-site backup is uploaded, downloaded, decrypted and restored | Settings → Backups | | |
| R34 #1–#8: Google Calendar's real-account checklist (§6), one row each | Your Google account | | |
| R40: `npm run eval:capture -- --yes` precision for the AI (target 90%), and the rules beside it | Terminal | | |
| R40: Read with AI and Ask with AI work in the app, and the buttons go when AI is turned off | Desktop and phone | | |

## 8. AI (optional)

Ash Tasks works fully without AI: Today's order, suggestions, reading pasted
text and the common questions all use rules on your device. AI only adds two
things, and only when you press their button: **Read with AI** on Capture text
(for messier writing than the rules read), and **Ask with AI** for a question
the rules don't know. Nothing calls it on a schedule, so it can't spend money
on its own.

**Turn it on for the server**

1. In the Claude Console (console.anthropic.com), make an API key for this
   app. Set a monthly spend limit on the Console's billing page too: it's the
   hard stop, whatever the app does.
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

**Check it (R40):** with the variables set in a terminal (never committed),
run the capture evaluation once against the real model:

```bash
AI_PROVIDER=anthropic ANTHROPIC_API_KEY=… npm run eval:capture -- --yes
```

It sends the 69 test messages in `test/fixtures/capture-eval.ts` (nothing of
yours), prints precision and recall for the AI and for the rules side by side,
and lists each disagreement. Record the numbers in §7. The target is 90%
precision. It costs 69 requests.

Then, in the app: paste a real message on Capture text, press *Read with AI*,
check the proposals and the *read by AI* note; ask a question the rules don't
know on Ask, check its links; turn AI off and confirm both buttons are gone.

