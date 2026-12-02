// Capture test samples (R41, shared/capture/samples.ts), kept on this device
// only: never sent to the server, never in a backup or an export, removed with
// the rest of this device's copy when you sign out. Saved only when you choose,
// and each one deleted for good when you delete it.

import { createStore, del, get, set, type UseStore } from 'idb-keyval';
import type { CaptureSample } from '../../shared/capture/samples';

let db: UseStore | null | undefined;
const store = () => {
  if (db === undefined) {
    try { db = typeof indexedDB === 'undefined' ? null : createStore('ash-tasks-samples', 'samples'); } catch { db = null; }
  }
  return db;
};
const keyOf = (userId: number) => `samples:${userId}`;

export async function listSamples(userId: number): Promise<CaptureSample[]> {
  const s = store();
  if (!s) return [];
  return ((await get<CaptureSample[]>(keyOf(userId), s)) ?? []).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export async function saveSample(userId: number, sample: CaptureSample): Promise<void> {
  const s = store();
  if (!s) throw new Error('This browser can’t keep samples (its storage is off).');
  await set(keyOf(userId), [...(await listSamples(userId)).filter((x) => x.id !== sample.id), sample], s);
}

export async function deleteSample(userId: number, id: string): Promise<void> {
  const s = store();
  if (!s) return;
  const rest = (await listSamples(userId)).filter((x) => x.id !== id);
  if (rest.length) await set(keyOf(userId), rest, s);
  else await del(keyOf(userId), s);
}

export async function deleteAllSamples(userId: number): Promise<void> {
  const s = store();
  if (s) await del(keyOf(userId), s);
}
