// The app frame: an inset sidebar on desktop (collapsible with "["), and on a
// phone a top bar, a bottom tab bar within thumb reach and a + button for
// quick add. The sections, their order and the four phone tabs are yours to
// arrange (Settings → Navigation). Below the sections: your pinned views and
// active projects, so most places are one click away.
//
// Keys: q add · ⌘K or / search · g then t/i/u/a/p/r go to a section ·
// ⌘Z undo · [ sidebar · ? all shortcuts.

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Archive, BarChart3, Bell, CalendarCheck2, ClipboardPaste, CalendarDays, CalendarRange, CloudOff, Filter, Folder, FolderKanban, Hourglass, Inbox, Keyboard, LayoutDashboard, LayoutGrid, ListTodo, LogOut, Menu as MenuIcon,
  Lightbulb, MessageCircleQuestion, MessagesSquare, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Repeat, Search, Settings, Sparkles, Users, Handshake,
} from 'lucide-react';
import type { Bootstrap } from '../../../shared/api';
import { DEFAULT_NAV, NAV_ITEMS } from '../../../shared/tasks/model';
import { todayModel } from '../../../shared/tasks/state';
import { waitingModel } from '../../../shared/tasks/commitments';
import { api, queryClient } from '../api';
import { initials } from '../format';
import { useActions } from '../store/actions';
import { StoreProvider, useData, useDay, useStore, useSyncState } from '../store/react';
import { activeProjects, liveTasks, tasksByProject, viewList } from '../store/select';
import { BulkBar } from './BulkBar';
import { Conflicts } from './Conflicts';
import { DeviceAlerts } from './DeviceAlerts';
import { PaletteProvider, useOpenPalette } from './Palette';
import { QuickAddProvider, useQuickAdd } from './QuickAdd';
import { SelectionProvider } from './Selection';
import { TaskPanel } from './TaskDetail';
import { OccurrenceProvider } from './Occurrences';
import { TimerChip } from './Timer';
import { useStatus } from './Status';
import { disablePush, useNotifications } from '../notify';
import { SIGNOUT_KEY } from '../session';
import { Button, Dialog, useOnline } from './ui';

const BootCtx = createContext<Bootstrap | null>(null);
export function useBoot(): Bootstrap {
  const b = useContext(BootCtx);
  if (!b) throw new Error('useBoot outside the app shell');
  return b;
}

/** Every section you can put in the sidebar and tab bar. */
export const NAV_META: Record<string, { label: string; to: string; icon: ReactNode; end?: boolean; key?: string }> = {
  overview: { label: 'Overview', to: '/overview', icon: <LayoutDashboard aria-hidden />, key: 'v' },
  today: { label: 'Today', to: '/', icon: <CalendarCheck2 aria-hidden />, end: true, key: 't' },
  suggestions: { label: 'Suggestions', to: '/suggestions', icon: <Lightbulb aria-hidden />, key: 's' },
  inbox: { label: 'Inbox', to: '/inbox', icon: <Inbox aria-hidden />, key: 'i' },
  capture: { label: 'Capture text', to: '/capture', icon: <ClipboardPaste aria-hidden />, key: 'x' },
  upcoming: { label: 'Upcoming', to: '/upcoming', icon: <CalendarRange aria-hidden />, key: 'u' },
  calendar: { label: 'Calendar', to: '/calendar', icon: <CalendarDays aria-hidden />, key: 'e' },
  routines: { label: 'Routines', to: '/routines', icon: <Repeat aria-hidden />, key: 'l' },
  communications: { label: 'Communications', to: '/communications', icon: <MessagesSquare aria-hidden />, key: 'c' },
  tasks: { label: 'All tasks', to: '/tasks', icon: <ListTodo aria-hidden />, key: 'a' },
  waiting: { label: 'Waiting On', to: '/waiting', icon: <Hourglass aria-hidden />, key: 'w' },
  commitments: { label: 'Commitments', to: '/commitments', icon: <Handshake aria-hidden />, key: 'k' },
  projects: { label: 'Projects', to: '/projects', icon: <FolderKanban aria-hidden />, key: 'p' },
  areas: { label: 'Areas', to: '/areas', icon: <LayoutGrid aria-hidden /> },
  people: { label: 'People', to: '/people', icon: <Users aria-hidden />, key: 'o' },
  insights: { label: 'Insights', to: '/insights', icon: <BarChart3 aria-hidden /> },
  ask: { label: 'Ask', to: '/ask', icon: <MessageCircleQuestion aria-hidden /> },
  archive: { label: 'Archive', to: '/archive', icon: <Archive aria-hidden />, key: 'r' },
};
const FOOT = [
  { to: '/whats-new', label: 'What’s new', icon: <Sparkles aria-hidden /> },
  { to: '/settings', label: 'Settings', icon: <Settings aria-hidden /> },
];

const COLLAPSE_KEY = 'at.rail';

export async function signOut() {
  // push on this device stops (the server turns it off with the session too)
  await disablePush().catch(() => undefined);
  try {
    await api('/api/auth/logout', { body: {} });
  } catch {
    // offline: the app won't open from this device's copy until the sign-out reaches the server (main.tsx)
    try { localStorage.setItem(SIGNOUT_KEY, '1'); } catch { /* private mode */ }
  }
  queryClient.clear();
  window.location.assign('/');
}

export function AppShell({ boot }: { boot: Bootstrap }) {
  return (
    <BootCtx.Provider value={boot}>
      <StoreProvider key={boot.me.id} userId={boot.me.id}>
        <SelectionProvider>
          <QuickAddProvider>
            <PaletteProvider>
              <OccurrenceProvider>
                <Frame />
              </OccurrenceProvider>
            </PaletteProvider>
          </QuickAddProvider>
        </SelectionProvider>
      </StoreProvider>
    </BootCtx.Provider>
  );
}

function useNav() {
  const data = useData();
  const nav = data.nav ?? DEFAULT_NAV;
  const known = (k: string) => k in NAV_META;
  // sections added since you arranged yours go where they'd be by default
  const order = nav.order.filter(known);
  for (const k of NAV_ITEMS) {
    if (order.includes(k)) continue;
    const before = DEFAULT_NAV.order.slice(0, DEFAULT_NAV.order.indexOf(k)).reverse().find((x) => order.includes(x));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, k);
  }
  return { items: order.filter((k) => !nav.hidden.includes(k)), tabs: nav.tabs.filter(known).slice(0, 4) };
}

function useCounts() {
  const data = useData();
  const day = useDay();
  const m = todayModel(liveTasks(data), day);
  return {
    today: m.counts.overdue + m.must.length + m.now.length, inbox: liveTasks(data).filter((t) => t.status === 'inbox').length, overdue: m.counts.overdue,
    followUps: waitingModel(liveTasks(data), day.selfId, day.today).due.length,
  };
}

function Frame() {
  const boot = useBoot();
  const store = useStore();
  const sync = useSyncState();
  const online = useOnline();
  const data = useData();
  const act = useActions();
  const quick = useQuickAdd();
  const palette = useOpenPalette();
  const navigate = useNavigate();
  const { items, tabs } = useNav();
  const counts = useCounts();
  const serverStatus = useStatus();
  const [more, setMore] = useState(false);
  const [help, setHelp] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSE_KEY) === 'collapsed'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem(COLLAPSE_KEY, collapsed ? 'collapsed' : 'open'); } catch { /* private mode */ }
  }, [collapsed]);

  // keys that work everywhere (except while typing)
  useEffect(() => {
    let g = 0;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); act.undo(); return; }
      if (typing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
      if (e.key === '[') setCollapsed((c) => !c);
      else if (e.key === '?') setHelp(true);
      else if (e.key === 'g') g = Date.now();
      else if (Date.now() - g < 1200) {
        const hit = Object.values(NAV_META).find((m) => m.key === e.key);
        if (hit) { e.preventDefault(); navigate(hit.to); }
        g = 0;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [act, navigate]);

  const leave = async () => {
    if (sync.pending > 0 && !leaving) { setLeaving(true); return; }
    await store.clear();
    await signOut();
  };

  const name = boot.me.displayName || boot.me.email;
  const status = sync.held ? 'Waiting for you' : !online || sync.offline ? `Offline${sync.pending ? ` · ${sync.pending} to save` : ''}` : sync.pending ? 'Saving…' : 'All saved';
  const attention = serverStatus.data?.attention ?? 0;
  const badge = (k: string) => (k === 'inbox' && counts.inbox ? counts.inbox : k === 'today' && counts.today ? counts.today : k === 'waiting' && counts.followUps ? counts.followUps : null);
  const views = viewList(data).filter((v) => v.pinned);
  const projects = activeProjects(data).filter((p) => p.status !== 'on_hold').slice(0, 12);
  const byProject = tasksByProject(data);

  return (
    <div className={`app ${collapsed ? 'collapsed' : ''}`}>
      <aside className="sidebar" aria-label="Main">
        <div className="rail">
          <NavLink to="/" className="wordmark" aria-label="Ash Tasks: Today">ash<span className="full">/tasks</span></NavLink>
          <div className="rail-actions">
            <Button variant="primary block" icon={<Plus aria-hidden />} onClick={() => quick.open()} title="New task (q)" aria-label="New task"><span className="label">New task</span></Button>
            <button className="search-btn" onClick={palette} title="Search (⌘K)"><Search aria-hidden /><span className="label">Search</span><kbd className="label">⌘K</kbd></button>
          </div>
          <nav className="nav" aria-label="Sections">
            {items.map((k) => {
              const m = NAV_META[k]!;
              const n = badge(k);
              return <NavLink key={k} to={m.to} end={m.end} title={m.label}>{m.icon}<span className="label">{m.label}</span>{n ? <span className={`count ${k === 'today' && counts.overdue ? 'hot' : ''}`}>{n}</span> : null}</NavLink>;
            })}
          </nav>
          {views.length > 0 && (
            <>
              <div className="nav-label">Views</div>
              <nav className="nav small" aria-label="Views">
                {views.map((v) => <NavLink key={String(v.id)} to={`/views/${String(v.id)}`} title={v.name}><Filter aria-hidden /><span className="label">{v.name}</span></NavLink>)}
              </nav>
            </>
          )}
          {projects.length > 0 && (
            <>
              <div className="nav-label">Projects</div>
              <nav className="nav small" aria-label="Projects">
                {projects.map((p) => {
                  const list = byProject.get(String(p.id)) ?? [];
                  const open = list.filter((t) => !t.completedAt).length;
                  return <NavLink key={String(p.id)} to={`/projects/${String(p.id)}`} title={p.name}><Folder aria-hidden /><span className="label">{p.name}</span>{open ? <span className="count dim">{open}</span> : null}</NavLink>;
                })}
              </nav>
            </>
          )}
          <div className="side-foot">
            <nav className="nav" aria-label="More">
              {FOOT.map((n) => <NavLink key={n.to} to={n.to} title={n.label}>{n.icon}<span className="label">{n.label}</span>{n.to === '/settings' && attention > 0 && <Attention n={attention} />}</NavLink>)}
            </nav>
            <TimerChip />
            <BellLink />
            <div className="me-card">
              <span className="avatar" aria-hidden>{initials(name)}</span>
              <span className="who"><b>{name}</b><span className={`sync ${!online || sync.offline ? 'off' : sync.pending ? 'busy' : ''}`}>{status}</span></span>
            </div>
            <button className="collapse-btn" onClick={() => void leave()}><LogOut aria-hidden /><span className="label">Sign out</span></button>
            <button className="collapse-btn" onClick={() => setCollapsed((c) => !c)} aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'} title="Toggle the sidebar ( [ )">
              {collapsed ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}<span className="label">{collapsed ? 'Show sidebar' : 'Hide sidebar'}</span>
            </button>
          </div>
        </div>
      </aside>

      <div className="main-col">
        <header className="mobile-bar">
          <NavLink to="/" className="wordmark" aria-label="Ash Tasks: Today">ash<span>/tasks</span></NavLink>
          <div className="end">
            <TimerChip compact />
            <BellLink compact />
            {(!online || sync.offline) && <span className="offline-chip"><CloudOff aria-hidden />Offline{sync.pending ? ` · ${sync.pending}` : ''}</span>}
            {online && !sync.offline && sync.pending > 0 && <span className="saving-chip"><RefreshCw aria-hidden />Saving</span>}
            <button className="icon-btn" onClick={palette} aria-label="Search"><Search aria-hidden /></button>
          </div>
        </header>
        <main className="page-main" id="main">
          <DeviceAlerts />
          {sync.ready ? <Outlet /> : <FirstLoad offline={!online || sync.offline} />}
        </main>
      </div>
      <TaskPanel />

      <BulkBar />
      <Conflicts />
      <button className="fab" onClick={() => quick.open()} aria-label="New task"><Plus aria-hidden /></button>

      <nav className="tabbar" aria-label="Sections">
        {tabs.map((k) => {
          const m = NAV_META[k]!;
          const n = badge(k);
          return <NavLink key={k} to={m.to} end={m.end}>{m.icon}<span>{m.label}</span>{n ? <i className="tab-count">{n}</i> : null}</NavLink>;
        })}
        <button className={more ? 'active' : ''} onClick={() => setMore(true)} aria-haspopup="dialog"><MenuIcon aria-hidden /><span>More</span></button>
      </nav>

      <Dialog open={more} onClose={() => setMore(false)} title="Go to">
        <nav className="more-list" aria-label="All sections" onClick={(e) => { if ((e.target as HTMLElement).closest('a')) setMore(false); }}>
          {items.filter((k) => !tabs.includes(k)).map((k) => { const m = NAV_META[k]!; return <NavLink key={k} to={m.to} end={m.end}>{m.icon}{m.label}</NavLink>; })}
          {views.map((v) => <NavLink key={String(v.id)} to={`/views/${String(v.id)}`}><Filter aria-hidden />{v.name}</NavLink>)}
          {FOOT.map((n) => <NavLink key={n.to} to={n.to}>{n.icon}{n.label}{n.to === '/settings' && attention > 0 && <Attention n={attention} />}</NavLink>)}
          <button className="more-out" onClick={() => void leave()}><LogOut aria-hidden />Sign out</button>
        </nav>
        <p className="dim small">{name} · {status}</p>
      </Dialog>

      <Dialog open={leaving} onClose={() => setLeaving(false)} title="Some changes haven’t been saved yet"
        footer={<><Button onClick={() => setLeaving(false)}>Stay signed in</Button><Button variant="danger" onClick={() => void store.clear().then(signOut)}>Sign out and lose them</Button></>}>
        <p className="muted">{sync.pending} change{sync.pending === 1 ? '' : 's'} on this device {sync.pending === 1 ? 'hasn’t' : 'haven’t'} reached the server, because it can’t be reached right now. Signing out removes this device’s copy, including {sync.pending === 1 ? 'that change' : 'those changes'}. Stay signed in and they’ll save when you’re back online.</p>
      </Dialog>

      <Dialog open={help} onClose={() => setHelp(false)} title="Keyboard shortcuts" footer={<Button onClick={() => setHelp(false)}>Close</Button>}>
        <dl className="keys">
          <dt><kbd>q</kbd></dt><dd>Add a task (paste a list to add many)</dd>
          <dt><kbd>⌘K</kbd> <kbd>/</kbd></dt><dd>Search, or go anywhere</dd>
          <dt><kbd>j</kbd> <kbd>k</kbd></dt><dd>Move down and up a list</dd>
          <dt><kbd>Enter</kbd></dt><dd>Open the task</dd>
          <dt><kbd>d</kbd></dt><dd>Done (or not done)</dd>
          <dt><kbd>t</kbd> <kbd>m</kbd> <kbd>s</kbd></dt><dd>Today, tomorrow, someday</dd>
          <dt><kbd>x</kbd></dt><dd>Select (then change many at once)</dd>
          <dt><kbd>⌫</kbd></dt><dd>Move to the trash</dd>
          <dt><kbd>⌘Z</kbd></dt><dd>Undo</dd>
          <dt><kbd>g</kbd> then <kbd>v</kbd> <kbd>t</kbd> <kbd>i</kbd> <kbd>u</kbd> <kbd>e</kbd> <kbd>l</kbd> <kbd>a</kbd> <kbd>w</kbd> <kbd>p</kbd> <kbd>o</kbd> <kbd>c</kbd> <kbd>r</kbd></dt><dd>Overview, Today, Inbox, Upcoming, Calendar, Routines, All tasks, Waiting On, Projects, People, Communications, Archive</dd>
          <dt>Calendar: <kbd>d</kbd> <kbd>w</kbd> <kbd>m</kbd> <kbd>a</kbd> <kbd>t</kbd> <kbd>←</kbd> <kbd>→</kbd></dt><dd>Day, week, month, agenda, back to today, earlier and later</dd>
          <dt><kbd>Alt</kbd> <kbd>↑</kbd> <kbd>↓</kbd></dt><dd>Move a time block by a quarter hour (with <kbd>Shift</kbd>, its end)</dd>
          <dt><kbd>[</kbd></dt><dd>Hide or show the sidebar</dd>
        </dl>
        <p className="dim small"><Keyboard aria-hidden className="ic-sm" /> Shortcuts don’t fire while you’re typing.</p>
      </Dialog>
    </div>
  );
}

/** The bell: unread notifications, and a warning dot if a delivery failed this week. */
function BellLink({ compact }: { compact?: boolean }) {
  const q = useNotifications();
  const unread = q.data?.unread ?? 0, failing = q.data?.failing ?? 0;
  const label = `Notifications${unread ? `: ${unread} unread` : ''}${failing ? `, ${failing} failed` : ''}`;
  return compact ? (
    <NavLink to="/notifications" className="icon-btn bell" aria-label={label}><Bell aria-hidden />{unread > 0 && <i className="bell-dot tnum">{unread}</i>}{failing > 0 && !unread && <i className="bell-dot warn">!</i>}</NavLink>
  ) : (
    <nav className="nav" aria-label="Notifications">
      {/* named by its words, then the count in words for screen readers: "Notifications (2 unread)" (WCAG 2.5.3) */}
      <NavLink to="/notifications" title={label}><Bell aria-hidden /><span className="label">Notifications</span>{unread > 0 && <span className="count" aria-hidden>{unread}</span>}{failing > 0 && <span className="count hot" aria-hidden>!</span>}{(unread > 0 || failing > 0) && <span className="sr-only">({[unread && `${unread} unread`, failing && `${failing} failed`].filter(Boolean).join(', ')})</span>}</NavLink>
    </nav>
  );
}

/** Settings' "!" when something in Status needs you; screen readers hear how many. */
function Attention({ n }: { n: number }) {
  return <><span className="count hot" aria-hidden>!</span><span className="sr-only">({n} {n === 1 ? 'thing needs' : 'things need'} you)</span></>;
}

function FirstLoad({ offline }: { offline: boolean }) {
  return (
    <div className="empty" style={{ minHeight: 360 }}>
      {offline ? <CloudOff aria-hidden /> : <RefreshCw className="spin" aria-hidden />}
      <b>{offline ? 'You’re offline' : 'Getting your tasks…'}</b>
      <p>{offline ? 'This device doesn’t have a copy of your tasks yet. Connect once and they’ll be here offline from then on.' : 'This is the first time on this device; after this it opens instantly, even offline.'}</p>
    </div>
  );
}
