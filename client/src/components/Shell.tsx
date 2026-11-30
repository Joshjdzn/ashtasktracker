// The app frame: an inset sidebar on desktop (collapsible with "["), and on a
// phone a top bar plus a bottom tab bar within thumb reach. Only sections that
// work appear: later phases add theirs to NAV.

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { CalendarCheck2, LogOut, PanelLeftClose, PanelLeftOpen, Settings, Sparkles } from 'lucide-react';
import type { Bootstrap } from '../../../shared/api';
import { api, queryClient } from '../api';
import { initials } from '../format';
import { useOnline } from './ui';

const BootCtx = createContext<Bootstrap | null>(null);
export function useBoot(): Bootstrap {
  const b = useContext(BootCtx);
  if (!b) throw new Error('useBoot outside the app shell');
  return b;
}

interface NavItem { to: string; label: string; icon: ReactNode; end?: boolean }
const NAV: NavItem[] = [
  { to: '/', label: 'Today', icon: <CalendarCheck2 aria-hidden />, end: true },
];
const FOOT: NavItem[] = [
  { to: '/whats-new', label: 'What’s new', icon: <Sparkles aria-hidden /> },
  { to: '/settings', label: 'Settings', icon: <Settings aria-hidden /> },
];

const COLLAPSE_KEY = 'at.rail';

export async function signOut() {
  await api('/api/auth/logout', { body: {} }).catch(() => undefined);
  queryClient.clear();
  window.location.assign('/');
}

export function AppShell({ boot }: { boot: Bootstrap }) {
  const online = useOnline();
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSE_KEY) === 'collapsed'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem(COLLAPSE_KEY, collapsed ? 'collapsed' : 'open'); } catch { /* private mode */ }
  }, [collapsed]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== '[' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      setCollapsed((c) => !c);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const name = boot.me.displayName || boot.me.email;
  return (
    <BootCtx.Provider value={boot}>
      <div className={`app ${collapsed ? 'collapsed' : ''}`}>
        <aside className="sidebar" aria-label="Main">
          <div className="rail">
            <NavLink to="/" className="wordmark" aria-label="Ash Tasks: Today">ash<span className="full">/tasks</span></NavLink>
            <nav className="nav" aria-label="Sections">
              {NAV.map((n) => <NavLink key={n.to} to={n.to} end={n.end} title={n.label}>{n.icon}<span className="label">{n.label}</span></NavLink>)}
            </nav>
            <div className="side-foot">
              <nav className="nav" aria-label="More">
                {FOOT.map((n) => <NavLink key={n.to} to={n.to} title={n.label}>{n.icon}<span className="label">{n.label}</span></NavLink>)}
              </nav>
              <div className="me-card">
                <span className="avatar" aria-hidden>{initials(name)}</span>
                <span className="who"><b>{name}</b><span>{!online ? 'Offline' : boot.me.displayName ? boot.me.email : 'Signed in'}</span></span>
              </div>
              <button className="collapse-btn" onClick={() => void signOut()}><LogOut aria-hidden /><span className="label">Sign out</span></button>
              <button className="collapse-btn" onClick={() => setCollapsed((c) => !c)} aria-label={collapsed ? 'Show the sidebar' : 'Hide the sidebar'} title="Toggle the sidebar ( [ )">
                {collapsed ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}<span className="label">Hide sidebar</span>
              </button>
            </div>
          </div>
        </aside>

        <div>
          <header className="mobile-bar">
            <NavLink to="/" className="wordmark" aria-label="Ash Tasks: Today">ash<span>/tasks</span></NavLink>
            <div className="end">{!online && <span className="offline-chip"><i aria-hidden />Offline</span>}</div>
          </header>
          <main className="page-main" id="main">
            <Outlet />
          </main>
        </div>

        <nav className="tabbar" aria-label="Sections">
          {[...NAV, ...FOOT].map((n) => <NavLink key={n.to} to={n.to} end={n.end}>{n.icon}<span>{n.label}</span></NavLink>)}
        </nav>
      </div>
    </BootCtx.Provider>
  );
}
