// Notifications on this device: whether push can work here, turning it on
// (permission, subscription, telling the server) and off, and the shapes the
// server sends. The bell and the history read /api/notifications.

import { useQuery } from '@tanstack/react-query';
import type { NotificationView, NotifySettings } from '../../shared/notify';
import { api } from './api';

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

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** Can this device get push, and is it on? (On an iPhone, only once the app is added to the Home Screen.) */
export async function pushHere(): Promise<{ state: PushHere; endpoint: string | null }> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { state: isIos() && !standalone() ? 'ios-install' : 'unsupported', endpoint: null };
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

/** Ask for permission, subscribe, and tell the server. Throws with a plain message if it can't. */
export async function enablePush(publicKey: string): Promise<void> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error(permission === 'denied' ? 'Notifications are blocked for this site. Allow them in your browser’s settings, then try again.' : 'Notifications weren’t allowed.');
  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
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
