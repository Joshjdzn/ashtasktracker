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
