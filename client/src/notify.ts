// Notifications on this device: whether push can work here, turning it on
// (permission, subscription, telling the server) and off, and the shapes the
// server sends. The bell and the history read /api/notifications.

import { useQuery } from '@tanstack/react-query';
import type { NotificationView, NotifySettings } from '../../shared/notify';
import { api } from './api';
import { isIos, isStandalone } from './install';

export interface NotifyState {
  settings: NotifySettings;
  discord: { configured: false } | { configured: true; label: string; status: 'ok' | 'broken' | 'untested'; lastError: string | null; lastSuccessAt: string | null };
  push: {
    publicKey: string; ready: boolean;
    subscriptions: { id: number; endpoint: string; userAgent: string; createdAt: string; lastSuccessAt: string | null; lastFailureAt: string | null; lastError: string | null; disabledAt: string | null; disabledReason: string | null }[];
  };
}
export interface NotificationList { notifications: NotificationView[]; upcoming: NotificationView[]; unread: number; failing: number }

export function useNotifications() {
  return useQuery({ queryKey: ['notifications'], queryFn: () => api<NotificationList>('/api/notifications'), refetchInterval: 60_000 });
}

export type PushHere = 'unsupported' | 'ios-install' | 'denied' | 'off' | 'on';


/** Can this device get push, and is it on? (On an iPhone, only once the app is added to the Home Screen.) */
export async function pushHere(): Promise<{ state: PushHere; endpoint: string | null }> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { state: isIos() && !isStandalone() ? 'ios-install' : 'unsupported', endpoint: null };
  }
  if (Notification.permission === 'denied') return { state: 'denied', endpoint: null };
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return { state: sub && Notification.permission === 'granted' ? 'on' : 'off', endpoint: sub?.endpoint ?? null };
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return true; // a browser that doesn't say: keep it
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

/** Ask for permission, subscribe, and tell the server. Throws with a plain message if it can't. */
export async function enablePush(publicKey: string): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error(permission === 'denied' ? 'Notifications are blocked for this site. Allow them in your browser’s settings, then try again.' : 'Notifications weren’t allowed.');
  const reg = await navigator.serviceWorker.ready;
  let existing = await reg.pushManager.getSubscription();
  // made with the server's earlier key (after a restore or a key change): push services would refuse it, so start again
  if (existing && !sameKey(existing.options.applicationServerKey, keyBytes(publicKey))) {
    await existing.unsubscribe().catch(() => false);
    existing = null;
  }
  const sub = existing ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await api('/api/push/subscriptions', { body: { endpoint: j.endpoint, keys: j.keys } });
}

export async function disablePush(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await api('/api/push/subscriptions/remove', { body: { endpoint: sub.endpoint } }).catch(() => undefined);
  await sub.unsubscribe();
}
