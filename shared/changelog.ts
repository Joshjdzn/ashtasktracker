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
    id: 1,
    date: '2026-11-30',
    title: 'Ash Tasks is set up',
    body:
      'Sign-in with two-step verification, a list of the devices signed in, API tokens for shortcuts, and encrypted backups taken every three hours (plus a nightly off-site copy once storage is connected). Capturing tasks comes next.',
  },
];

export const LATEST_CHANGE = CHANGELOG[0]?.id ?? 0;
