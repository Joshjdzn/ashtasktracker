// What this device remembers about being signed in, beyond the server's cookie:
//
// · a sign-out that couldn't reach the server (offline): the app doesn't open
//   from this device's copy until it has (main.tsx finishes it when online);
// · when the server last confirmed you're signed in: a device offline for more
//   than MAX_OFFLINE_DAYS stops opening from its copy, and the copy is cleared
//   the way signing out clears it (unsaved changes sealed for the server first).
//   So a lost laptop or phone kept offline doesn't keep your tasks readable.

export const SIGNOUT_KEY = 'at.signout';
const VERIFIED_KEY = 'at.verified';
export const MAX_OFFLINE_DAYS = 14;

const read = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } };

export const signOutPending = () => read(SIGNOUT_KEY) === '1';
export const clearSignOutPending = () => write(SIGNOUT_KEY, null);

/** The server just said you're signed in. */
export const markVerified = (now = Date.now()) => write(VERIFIED_KEY, String(now));

/** This device hasn't heard from the server that you're signed in for too long. A device that never recorded it counts from now. */
export function offlineTooLong(now = Date.now()): boolean {
  const v = Number(read(VERIFIED_KEY));
  if (!v) { markVerified(now); return false; }
  return now - v > MAX_OFFLINE_DAYS * 86_400_000;
}
