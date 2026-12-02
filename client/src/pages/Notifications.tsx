// Notifications: what's coming in the next day, and the history: what was sent,
// where it got to (in the app, each device, Discord), what was held for quiet
// hours or not sent and why, and any delivery that failed. Done and snooze
// work from here too.

import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AlarmClockOff, AlertTriangle, Bell, Check, CheckCheck, Clock3, Monitor, Send } from 'lucide-react';
import type { DeliveryView, NotificationView } from '../../../shared/notify';
import { api } from '../api';
import { useDay } from '../store/react';
import { useNotifications } from '../notify';
import { Button, Empty, ErrorState, Loading, PageHead, Panel, useToast } from '../components/ui';
import { dayLabel, dayOfInstant } from '../format';

const STATE: Record<DeliveryView['state'], string> = {
  pending: 'waiting to send', sending: 'sending', sent: 'delivered to the service', failed: 'failed', gone: 'not sent (device unsubscribed)', held: 'held for quiet hours', skipped: 'not sent (too late)',
};

export function NotificationsPage() {
  const q = useNotifications();
  const qc = useQueryClient();
  const toast = useToast();
  const day = useDay();
  // opening the page reads them
  useEffect(() => { if (q.data?.unread) void api('/api/notifications/read', { body: {} }).then(() => qc.invalidateQueries({ queryKey: ['notifications'] })); }, [q.data?.unread, qc]);
  const act = async (n: NotificationView, action: 'done' | 'snooze', minutes?: number) => {
    try {
      await api(`/api/notifications/${n.id}/act`, { body: { action, ...(minutes ? { minutes } : {}) } });
      toast({ kind: 'ok', message: action === 'done' ? `Done: “${n.title}”` : `Snoozed: “${n.title}” comes back ${minutes === 10 ? 'in 10 minutes' : 'in an hour'}` });
      await qc.invalidateQueries();
    } catch (e) { toast({ kind: 'error', message: (e as Error).message }); }
  };
  const head = <PageHead title="Notifications" sub="What’s coming, and everything sent: where it got to, and why anything wasn’t."
    tools={<Link className="btn" to="/settings/notifications">Settings</Link>} />;
  // the history lives on the server: offline, the page still opens and says why it's empty
  if (q.isPending) return <>{head}<Loading /></>;
  if (q.error) return <>{head}<ErrorState error={q.error} retry={() => void q.refetch()} /></>;
  const { notifications, upcoming, failing } = q.data;
  const when = (iso: string) => {
    const d = new Date(iso);
    // by your day, like notes: something sent at 12:30 AM is "Today 12:30 AM" until the rollover, not "Tomorrow"
    const date = dayOfInstant(d, day);
    return `${dayLabel(date, day.today)} ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: day.tz })}`;
  };
  return (
    <>
      {head}
      <div className="stack s4">
        {failing > 0 && (
          <div className="device-alert bad" role="alert"><AlertTriangle aria-hidden /><div><b>{failing} {failing === 1 ? 'delivery' : 'deliveries'} failed this week.</b><p>See which below. A device that unsubscribed needs push turned on again; a Discord webhook that stopped working needs setting again.</p><Link className="link" to="/settings/notifications">Notification settings</Link></div></div>
        )}
        {upcoming.length > 0 && (
          <Panel title="Coming up" sub="The next 24 hours, planned from your tasks, routines and settings; they change if those do.">
            <ul className="notif-list">{upcoming.map((n) => <li key={n.id} className="notif upcoming"><Clock3 aria-hidden /><span className="nf-main"><b>{n.title}</b>{n.body && <span className="muted">{n.body}</span>}</span><span className="dim small">{when(n.fireAt)}</span></li>)}</ul>
          </Panel>
        )}
        <Panel title="Sent" tools={notifications.some((n) => !n.readAt && n.state === 'sent') ? <Button variant="sm ghost" icon={<CheckCheck aria-hidden />} onClick={() => void api('/api/notifications/read', { body: {} }).then(() => qc.invalidateQueries({ queryKey: ['notifications'] }))}>Mark all read</Button> : undefined}>
          {notifications.length === 0 ? <Empty icon={<Bell aria-hidden />} title="Nothing yet">Reminders, your routines’ sessions, follow-ups, the morning agenda and the evening review arrive here (and on your devices, if you turn push on).</Empty> : (
            <ul className="notif-list">
              {notifications.map((n) => (
                <li key={n.id} className={`notif ${n.readAt ? '' : 'unread'} state-${n.state}`}>
                  <Bell aria-hidden />
                  <span className="nf-main">
                    <Link to={n.link}><b>{n.title}</b></Link>
                    {n.body && <span className="muted">{n.body}</span>}
                    {n.note && <span className="nf-note">{n.note}</span>}
                    {n.state === 'sent' && n.deliveries.some((d) => d.channel !== 'bell') && (
                      <span className="nf-deliveries">
                        {n.deliveries.filter((d) => d.channel !== 'bell').map((d) => (
                          <span key={`${d.channel}${d.target}`} className={`mchip ${d.state === 'sent' ? 'mint' : d.state === 'failed' || d.state === 'gone' ? 'red' : 'plain'}`} title={d.error ?? undefined}>
                            {d.channel === 'push' ? <Monitor aria-hidden /> : <Send aria-hidden />}{d.channel === 'push' ? 'Push' : 'Discord'}: {STATE[d.state]}{d.error && d.state !== 'sent' ? ` (${d.error})` : ''}
                          </span>
                        ))}
                      </span>
                    )}
                  </span>
                  <span className="nf-side">
                    <span className="dim small">{when(n.fireAt)}</span>
                    {n.state === 'sent' && !n.actedAt && n.subjectIds.length === 1 && n.category !== 'agenda' && n.category !== 'review' && (
                      <span className="nf-actions">
                        <button className="btn sm" onClick={() => void act(n, 'done')}><Check aria-hidden />Done</button>
                        <button className="btn sm ghost" onClick={() => void act(n, 'snooze', 60)}><AlarmClockOff aria-hidden />1 h</button>
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
