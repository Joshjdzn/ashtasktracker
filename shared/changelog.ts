// What's new: every change you'd notice, newest first. The What's new page reads
// this; add an entry at the top with every user-visible change.

export interface Change {
  id: number;
  date: string; // 'YYYY-MM-DD'
  title: string;
  body: string;
}

export const CHANGELOG: Change[] = [
  {
    id: 19,
    date: '2026-12-02',
    title: 'Late nights count toward the day you were finishing, everywhere',
    body:
      'Your day runs from its rollover (4 AM unless you changed it) to the next, and now everything that looks back at what you did agrees with Today: something finished, handed off, reviewed or touched after midnight belongs to the day you were finishing. That covers how long a project has been quiet, when an area’s next review is due, how long you’ve been waiting on someone, Insights’ weeks, the weekly summary, the “Done” date on a task, a template’s last use, Recently done, and the times in your notifications (a 12:30 AM one says Today, not Tomorrow). Appointments, routine windows and the dates you set keep their calendar dates.',
  },
  {
    id: 18,
    date: '2026-12-02',
    title: 'Easier to tap, and to use with a screen reader',
    body:
      'On a phone every button, filter and link that stands on its own is now at least 44 points tall, small ones included. A task marked ! or !! shows the mark beside its title again, not on a line of its own. In Waiting On and Commitments, a person’s name on a row opens that person and the rest of the row opens the task. Screen readers hear what each control shows (Got it, the day in the calendar, Hide sidebar), why a task is first in What to do first, how many notifications are unread, and the calendar’s hours and Insights’ tables can be scrolled from the keyboard. Some faint text on lighter rows and on time blocks is easier to read, and a long reason under a task wraps on a phone instead of widening the page. Also fixed: after midnight, Ask no longer says you’ve been waiting “-1 days” for something you handed off since then.',
  },
  {
    id: 17,
    date: '2026-12-02',
    title: 'Status, and moving to a new authenticator app',
    body:
      'Settings → Status shows whether backups, off-site copies, the background jobs, Google Calendar, calendar subscriptions and notifications are working, and says what to do when one needs you; Settings in the sidebar shows ! while anything does. Settings → Security → Move to a new authenticator app sets up codes on a new phone (your recovery codes and passkeys stay). A background job the server was in the middle of when it restarted now runs again instead of waiting for its next turn. Capture text → Keep as a test sample keeps a message and what you kept from it on this device only (hide emails, numbers and links first, or edit it), so you can check how well the rules read your own messages; it’s never sent anywhere, and you can delete each one for good.',
  },
  {
    id: 16,
    date: '2026-12-02',
    title: 'Faster with years of history',
    body:
      'Ash Tasks was tested with ten years of made-up history and made faster where it slowed down. Search answers in a fraction of the time, on the device and on the server. A long list (Today, All tasks, a view) shows its first 100 tasks with Show more and Show all below, so a big backlog opens quickly on a phone; a project’s list still shows every task so you can reorder it. Suggestions, Insights over a year, backups, the export and restoring a backup all take less time and memory.',
  },
  {
    id: 15,
    date: '2026-12-02',
    title: 'Passkeys, and a safer way in',
    body:
      'Settings → Security → Passkeys: add a passkey on each of your devices (it asks for a code from your authenticator app first), name it, see when it was last used, and remove it when you need to. A passkey signs you in on its own (your face, fingerprint or device PIN), or stands in for the code from your authenticator app; your password, the app and recovery codes keep working. Signing in is harder to guess: wrong codes are counted on their own, so someone with your password can’t keep trying codes, and you get a notice if someone enters your password but not the code. A device you’ve signed in on before can’t be locked out by strangers guessing. Settings → Devices shows sign-ins still waiting for a code, and has Sign out everywhere and turn off access, which signs out every other device and turns off API tokens, the calendar address, Discord and your passkeys at once (add them again afterwards). Turning push on and setting Discord now ask for a code first, and signing out of a device turns its push off. API tokens can stop by themselves after 90 days or a year. If you sign out while offline, Ash Tasks finishes signing out when you’re back online, and a device that hasn’t been online for two weeks clears its copy of your tasks. Restoring a backup from a file now shows when it was made and what’s in it first. You’ll be asked to sign in once after this update.',
  },
  {
    id: 14,
    date: '2026-12-02',
    title: 'Export everything, in files you can open anywhere',
    body:
      'Settings → Export your data makes one .zip of everything that’s yours: readable notes (open tasks by project, finished tasks by year, projects, people with what’s open between you and your notes, routines), spreadsheets (tasks, routines and each time they were due, commitments, recorded time, your calendar, custom fields and your full history), the complete record as JSON, a calendar file for any calendar app, and your attachments in a folder per task or project. It opens without Ash Tasks, and every file is listed with a checksum so you can check nothing is missing or changed. Passwords, codes, tokens and other credentials are never in it. It asks for a code from your authenticator app first, like a backup download. CSV files from Insights and the export now save a title that starts with = or + as text, so a spreadsheet can’t run it as a formula.',
  },
  {
    id: 13,
    date: '2026-12-02',
    title: 'What to do first and why, suggestions, capture from pasted text, Ask, and Insights',
    body:
      'Today opens with Your day: your appointments, the open time left, and up to three things to do first, each with why (overdue, due today, a promise, preparation for an appointment, what it unblocks, whether it fits today) and whether its date is a hard deadline, flexible or optional. How this is ordered shows the rules: your own priorities and deadlines decide it, never a hidden score. The morning agenda says the same. Suggestions (in the sidebar, on Today and in the weekly review) point out an overdue promise, no reply, a follow-up to set, a stalled project, deadlines your time won’t cover, unfinished preparation, a routine often not done in its window, a neglected area, a likely duplicate, or one task holding others up. Accept one (it’s one change you can undo), set it aside for a few days, or dismiss it with a word on why; it stays away until its facts change. At most one quiet notice a day for urgent ones (Settings → Notifications). Capture text: paste a message, chat, email or notes and see what it asks of you, what was promised both ways, appointments and things that repeat, each quoting its words and marked said or worked out; a date or name that could mean two things asks you which. Edit, untick, combine or reject them, then add them all as one change. It works offline, on your device. Ask answers the common questions (what’s most important today, what you’re waiting on, what you promised this week, which projects are behind, what to prepare for tomorrow, your free time, what you’ve neglected) from your own records. Find time, in a task’s Calendar, offers open slots or work sessions before its deadline. Insights counts your history (what you finished, planned against done, routines, time, estimates, promises, waiting, projects, what keeps moving), each with how it’s counted and a CSV, with no scores or streaks. AI is optional and off: if the server has it set up, Settings → AI shows exactly what would be sent before you turn it on, and it’s used only when you press Read with AI or Ask with AI.',
  },
  {
    id: 12,
    date: '2026-12-01',
    title: 'A calendar: appointments, time blocks, your hours, and Google Calendar (beta)',
    body:
      'Calendar (in the sidebar) shows your appointments, tasks with a day, deadlines, time blocks, routines, and tasks you’ve tied to an appointment, each its own colour and shape, as a Day, Week, Month or Agenda; Show hides any of them. On a computer, drag across empty time to block it for a task or make an appointment, and drag a block to move it. On a phone, Day has the week above it, Week is a list, and Month has dots. Open an appointment to add what to do before or after it (2 days before, 30 minutes before, an hour after, the next day, or your own timing). When it moves, you’re asked before anything tied to it moves, unless you said to move it too; dates you set yourself never move. A task can have several time blocks: blocking time doesn’t copy the task, a done block can add its time to the task, and removing one leaves the task. Each day shows its free time (your hours, protected time and a buffer around busy events, in Settings → Calendar), with blocked time apart from estimates; tasks with no estimate are counted, never given one. Today, the Overview, the end-of-day review and the weekly review show what’s booked and what to prepare. You’re reminded before appointments (30 minutes unless you change it). Google Calendar (beta) reads the calendars you choose and puts your time blocks in a calendar of its own; it can’t change anything else. You can also subscribe to other calendars’ ICS addresses, and give other calendar apps a private address for your tasks and blocks. An all-day appointment shows as free time, as it does in Google; a timed one takes its time.',
  },
  {
    id: 11,
    date: '2026-12-01',
    title: 'Reorder a project’s list, starter templates, and off-site copies kept as long as you choose',
    body:
      'In a project’s List, drag a task to another place or section, or use Alt and the arrow keys; on a phone each task has a Move button. The Board shows the same order. Templates now has a library of starter templates (moving home, a room or studio, a trip, monthly finances, annual admin, home maintenance, an event, a general project): look at one, and Add to my templates makes it yours to change. Nothing is made until you use it. Off-site backups are now kept for a set time (90 days unless you change it), and older ones are removed for you. A file you’ve removed is deleted from your storage only once nothing kept could need it: not anything here, not the trash, not any backup still kept here or off-site, and only after a further 7 days. When Ash Tasks can’t be sure, it keeps everything and says why. Settings → Backups shows the policy, what the last cleanup did, and a preview of the next one.',
  },
  {
    id: 10,
    date: '2026-12-01',
    title: 'Boards, timelines, templates and the weekly review',
    body:
      'A project can now be a List, a Board or a Timeline of the same tasks. On the Board, columns are sections, status, priority, who it’s with, or one of your fields; drag a card, use its Move menu, or Alt and the arrow keys. The Timeline shows only the dates tasks have (a start and end, a planned day, a deadline, a milestone), arrows for what waits for what, and what’s likely to slip and why; moving a task asks first if something waiting for it would start too early. Save a setup as a view of the project. Templates: save a project as one, or start from scratch, with dates counted from the start or the deadline; check every date in the preview and change anything for that project only. A routine can make a project from a template each time (Monthly finances), and a routine set to “Ask me” asks on your Inbox when one isn’t done in its time. Fields: your own details on tasks (Settings → Fields), shown only when used, and usable in filters (field:Amount>100), sorting and the Board. The weekly review (from the end-of-day review, or Today at the turn of the week) brings your week together in fifteen minutes and picks next week’s priorities. Files can be attached to tasks and projects. People have contact details, and Nudge can draft a message to copy or open in your app (it never sends one). Settings → Projects sets when a project needs attention; a project can have its own. Kept and cancelled commitments now go back as far as you have them.',
  },
  {
    id: 9,
    date: '2026-12-01',
    title: 'People, commitments, projects and areas',
    body:
      'A person’s page is now the one place for them: a dated notes log (a line and Enter; edit, re-date or delete it; search it), what you owe them and what they owe you with the dates (and when a promise moved), follow-ups, important dates like birthdays (a reminder ahead and on the day, and a prep task such as “buy a gift”), and everything done with them. People can be sorted into family, friends, work, contractors and services, if you like. Commitments (g k) lists every promise and request both ways: outstanding, overdue, moved, kept or cancelled. “Followed up” now opens Nudge: it records that you followed up, with a note if you want, and when to next; it never sends anything. Waiting On points out what’s past its date or has waited more than two weeks. Projects show progress as a pip per task with milestones apart (and effort only when estimates cover the work), what needs attention and why, the next things you can do, a notes log and history, and can be archived and restored whole. Areas have a dashboard and an optional review every week, month or quarter. Finishing a reply logs “Replied” on the person. Dates in the middle of a line read as a sentence: “due today”, “follow up Fri”, “due Nov 28”.',
  },
  {
    id: 8,
    date: '2026-12-01',
    title: 'Share to Ash Tasks, and install it',
    body:
      'Once Ash Tasks is installed on an Android phone (or in Chrome on a computer), it appears in the Share menu: share a page, a message or a note and its first line opens in quick add, with the rest and the link in the task’s notes. Settings → This device can install the app where your browser allows it, and says how on an iPhone (Safari’s Share → Add to Home Screen, which is also what notifications need there).',
  },
  {
    id: 7,
    date: '2026-12-01',
    title: 'Unsaved changes are locked when you’re signed out',
    body:
      'If a session ends before this device could save everything, what’s left is now locked so only your account can open it: the sign-in screen shows how many changes are waiting and nothing else. Sign back in and they’re saved straight away. Another account signing in on the same device can’t open or send them. Notifications now opens offline too, and says it can’t reach the server rather than looking empty. Fixes: a reminder held for quiet hours now says when it was due, rather than “Now”; typing a new schedule for a habit (“every day”) no longer keeps the preset’s “3 times” target; the morning agenda and evening review move when you change their time or your time zone; and something you hand off while offline is waiting from when you did it, not from when it was sent.',
  },
  {
    id: 6,
    date: '2026-12-01',
    title: 'Notifications',
    body:
      'Reminders now reach you: in the app (the bell), as push notifications on your phone and computer, and in Discord if you connect a webhook. Your Messages sessions come as one reminder each (morning and evening), not one per platform, and a session you’ve already ticked off sends nothing. Each task and routine can follow your defaults, have its own reminders, or have none, and can escalate if it’s still not done. Quiet hours hold messages until the morning, several due together arrive as one, and you can snooze or finish a task from a notification. A morning agenda and an evening review reminder are on by default (Settings → Notifications). The history shows what reached each device and Discord, and says plainly when something failed.',
  },
  {
    id: 5,
    date: '2026-12-01',
    title: 'Overview, Focus, end of day, and who owes what',
    body:
      'Overview is your command centre: what needs you, what’s due, routines, messages, projects, what’s coming, what others owe you, deadlines, weekly goals and what you’ve done, with quick capture. Arrange the widgets, hide the ones you don’t use, and bring them back. Focus shows one task (or a queue) full screen with its timer, notes, checklist and subtasks; pausing keeps the time, and “Interrupted” lets you jot down what came up. Review the day in the evening: decide what’s still open (one at a time or together), see routines without any backlog, and pick up to three priorities for tomorrow. Nothing moves unless you choose it. Time spent shows on tasks, and you can add time by hand. People now tell apart what you’re doing for someone, what they asked, what you promised (by when), what you handed off, what they owe you (by when) and what to follow up, with a Waiting On page. Type “follow up fri”, “promised @Mom” or “@Sam owes me”. When a schedule change drops an open occurrence, you can keep it as a task.',
  },
  {
    id: 4,
    date: '2026-12-01',
    title: 'Routines',
    body:
      'Anything you do again and again now has a home in Routines: several times a day, any time that day, weekly, monthly, yearly, after you last did it, or a goal like 3 times a week. Say it the way you would (“every day at 10am and 10pm”) and see the next ones before you save. Each routine chooses what happens if one isn’t done in its window: it expires, the latest is kept, each is carried forward, or the schedule shifts. Group routines (your Messages: Texts, WhatsApp, iMessage) and Today shows each session as one card with a tick per platform. Pause one, add an exception, or turn on Away Mode. Upcoming shows the daily ones once and folds the rest into each day. Count toward a target (+1, minutes, glasses) and time things with the timer. Communications shows your check-ins next to the replies you owe, which stay separate tasks. On a phone, Routines takes Projects’ place in the tab bar unless you’ve arranged your own (Settings → Navigation).',
  },
  {
    id: 3,
    date: '2026-12-01',
    title: 'Your devices, more carefully',
    body:
      'Trusted devices now stay signed in for 90 days after you last use them (or a year, if you choose, in Settings → Devices). When a session ends, this device’s copy of your tasks is removed; anything you hadn’t saved yet waits until you sign back in. After a restore from a backup, changes made on a device before it wait for you to save or discard them. If a device runs out of storage, you’re told straight away. Settings → This device shows what it keeps.',
  },
  {
    id: 2,
    date: '2026-11-30',
    title: 'Tasks are here',
    body:
      'Add a task from anywhere with q or the + button, typed the way you’d say it (“call @Sam tomorrow 3pm #home”), or paste a whole list. Today sorts your day into Now, Must do, Could do and Waiting on others. Projects with sections, areas, tags, people and promises, checklists and subtasks, separate dates for when, the deadline and available-from, filters you can save as views, search (⌘K), history, and Undo for everything. It all works offline and saves when you’re back.',
  },
  {
    id: 1,
    date: '2026-11-30',
    title: 'Ash Tasks is set up',
    body:
      'Sign-in with two-step verification, a list of the devices signed in, API tokens for shortcuts, and encrypted backups taken every three hours (plus a nightly off-site copy once storage is connected). Capturing tasks comes next.',
  },
];

export const LATEST_CHANGE = CHANGELOG[0]?.id ?? 0;
