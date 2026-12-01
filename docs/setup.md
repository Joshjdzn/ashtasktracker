# Setting up Ash Tasks: what only you can do

What to configure outside the code, in the order you'll need it, and the
real-world checks that close Phase 3's open criteria (plan.md R15, R17, R18).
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

## 6. Record the checks

Copy this into the Phase 3 PR (or a comment), filled in:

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
