# Getting things back: a recovery guide

You don't need to know how Ash Tasks works inside to follow this. Find the
situation you're in, and do the steps in order.

## What keeps your data safe

| Layer | What it is | Where | How often |
|---|---|---|---|
| **Undo and history** | Every change can be undone; each task, project and routine shows its history | In the app | Every change |
| **Trash** | Deleted things wait 30 days before they're gone | Settings → Trash, or the Archive | Kept 30 days |
| **Backups on the server** | Encrypted copies of everything | Settings → Backups | Every 3 hours (when something changed) and at every start; kept: 2 days, then one a day for a month, one a week for 6 months, and any you pin |
| **Off-site copy** | The newest backup and your attachment files, encrypted, in your own storage bucket (Cloudflare R2) | Your bucket, under `ash/snapshots/` and `ash/files/` | Every night at 3:17 |
| **Your export** | Everything in open files you can read anywhere | Wherever you save it (Settings → Export your data) | When you make one |
| **Railway's database backups** | If your Railway plan includes them | Railway | Railway's schedule (a third layer; not relied on) |

## Keep these somewhere safe (your password manager)

1. **`BACKUP_ENCRYPTION_KEY`**: the key every backup is encrypted with. **Without it, no backup can be read, by anyone, including you.** It's on Railway in the service's Variables; keep a copy.
2. **Your storage bucket's details**: the endpoint, bucket name, access key ID and secret (the `BACKUP_S3_…` variables on Railway).
3. **Your recovery codes** for two-step sign-in (shown when you set it up, or Settings → Security → New recovery codes).
4. **`OWNER_EMAIL`**: the email you sign in with.

---

## "I changed or deleted something by mistake"

1. Press **Undo** in the message that appears, or `Ctrl+Z` / `⌘Z`, straight away.
2. Later: open the task (or project, routine) → **History** → undo that change. Undo never overwrites anything you've changed since.
3. Deleted: **Archive → Trash** (30 days) → **Restore**.

## "Today went badly wrong: go back to how things were earlier"

1. **Settings → Backups.** Find the time you want (each says when it was made).
2. Press **Restore** on it, and confirm with a code (or a passkey).
3. Ash Tasks first saves a backup of *how things are right now* ("Before a restore" in the list), so you can undo the restore by restoring that one.
4. Every device reloads. Changes a device made offline after the backup are shown to you to decide on; changes to things the restore took away are refused, not half-applied.

Your password, two-step sign-in, passkeys, devices and API tokens aren't touched by a restore.

## "The server or its database is gone" (a disaster)

You need: your Railway account, `BACKUP_ENCRYPTION_KEY`, your bucket's details and `OWNER_EMAIL`.

1. **A new database.** On Railway, add a new PostgreSQL to the project (or a new project), as in [production.md](production.md) §2.
2. **The app, pointed at it.** Deploy Ash Tasks again with the same variables as before: above all the **same `BACKUP_ENCRYPTION_KEY`**, the same `BACKUP_S3_…` values, `OWNER_EMAIL`, and an `OWNER_PASSWORD` (it becomes your password on this new server). Wait for it to show healthy.
3. **Sign in** with `OWNER_EMAIL` and that password, and set up two-step sign-in again with your authenticator app (the new server doesn't know the old one).
4. **Get the newest off-site backup.** In the Cloudflare dashboard: R2 → your bucket → `ash/snapshots/` → the newest year and month → the newest `.atb` file → Download.
   - *Optional, on your computer, before touching the server:* check the file opens and restores, with the drill below.
5. **Settings → Backups → Restore from a file** → choose the `.atb` file. Ash Tasks shows **when it was made** and what's in it (tasks, projects, people…). Check it's the newest one, then **Restore**.
6. **Attachments** come back from the bucket by themselves: they start downloading straight after the restore (and anything left over is picked up that night). Until a file is back, opening it says so.
7. **Calendars:** Google reconnects with Settings → Calendar → *Connect* (the sign-in to Google isn't in backups, by design). Nothing is duplicated: events are matched to the ones you had. Calendar subscriptions refresh on their own.
8. **On each of your devices:** sign in again. Turn push on again (Settings → Notifications → *Turn on push here*), set Discord again if you used it, and add passkeys again (Settings → Security). Make new API tokens for your iPhone Shortcut (Settings → API tokens).

## "Is my backup actually any good?" (the drill: do this every few months)

On a computer with the Ash Tasks code and Node.js:

```bash
BACKUP_ENCRYPTION_KEY='the key from your password manager' npm run backup:drill -- ~/Downloads/ash-tasks-20261202T031700Z-41.atb
```

It decrypts the file, restores it into a throwaway database in memory (nothing
is written anywhere, your server isn't touched), checks every table, and
prints when the backup was made and what's in it. `OK` at the end means it
would bring Ash Tasks back. A wrong key says so plainly.

The first time you do this with a real off-site copy, it completes the
off-site criterion (plan.md R1): record the date and the output.

## "I lost my phone with the authenticator app"

1. Sign in with your password, then **Use a recovery code**. Each works once.
2. Or, if you've added a passkey on another device: **Use a passkey instead**.
3. Once in: Settings → Devices → **Sign out everywhere and turn off access** (if the phone is lost rather than broken), and set up the authenticator on your new phone: Settings → Security → **Move to a new authenticator app**. Your recovery codes and passkeys stay as they are.

No recovery codes and no passkey? See the next section.

## "I can't sign in at all" (forgotten password, or no second factor left)

This uses Railway, where only you have access:

1. On Railway, set `OWNER_PASSWORD` to a new password and `OWNER_PASSWORD_RESET` to `1`. Redeploy (or restart).
2. Sign in with `OWNER_EMAIL` and that password. Two-step sign-in is set up again from scratch (your old authenticator, recovery codes and passkeys stop working).
3. **Remove `OWNER_PASSWORD_RESET`** from Railway's variables. (Leaving it does nothing more: it works once per password. But remove it.)

The reset also signs out every device and turns off API tokens, the calendar
address, Discord and passkeys: whoever had them doesn't any more.

## "A device was lost or stolen"

1. From any device that's signed in: Settings → Devices → **Sign out everywhere and turn off access**. Every other device is signed out (push stops on them), API tokens and the calendar address stop working, Discord is removed.
2. If you think someone may know your password: Settings → Security → change it.
3. A device that stays offline clears its copy of your tasks after two weeks without hearing from the server; its disk encryption and screen lock protect it until then.

## "Backups → Off-site copy says there's been no copy for two days"

1. Check the bucket details on Railway (`BACKUP_S3_…`): a key may have expired or been deleted in Cloudflare.
2. The message shows what the bucket answered. Fix it, and the next night's run catches up.
3. Backups on the server carry on meanwhile.

## "I lost `BACKUP_ENCRYPTION_KEY`"

The backups made with it can't be opened by anyone. While your server is still
running:

1. **Settings → Export your data** (everything, readable without the key).
2. Set a new key on Railway (`openssl rand -base64 32`), keep it in your password manager, and redeploy. New backups use it from then on.

## What a backup doesn't hold (on purpose)

Sign-in secrets (password, authenticator, recovery codes, passkeys, sessions,
API tokens), Google's sign-in, Discord's webhook, push subscriptions, and the
reminders already sent. A restore can never sign someone in or bring back a
token you revoked. Those are set up again, as in step 8 above.
