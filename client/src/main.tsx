import { StrictMode, Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { CloudOff } from 'lucide-react';
import '@fontsource-variable/inter';
import '@fontsource-variable/bricolage-grotesque';
import './styles/tokens.css';
import './styles/app.css';
import type { AuthStatus, Bootstrap } from '../../shared/api';
import { api, ApiError, queryClient } from './api';
import './install'; // listens for the browser's install prompt from the first moment (it's sent once)
import { forgetCopy, sealRetained, waitingByAccount } from './store/store';
import { AppShell } from './components/Shell';
import { Button, Empty, ErrorState, Loading, ToastProvider } from './components/ui';
import { ReauthProvider } from './reauth';
import { MAX_OFFLINE_DAYS, clearSignOutPending, markVerified, offlineTooLong, signOutPending } from './session';
import { SignIn } from './pages/SignIn';
import { TodayPage } from './pages/Today';
import { InboxPage } from './pages/Inbox';
import { UpcomingPage } from './pages/Upcoming';
import { TasksPage, ViewPage } from './pages/Tasks';

// Loaded when first opened (and kept by the service worker for offline use):
// the pages you don't need the moment the app opens.
const RoutinesPage = lazy(() => import('./pages/Routines').then((m) => ({ default: m.RoutinesPage })));
const RoutinePage = lazy(() => import('./pages/Routines').then((m) => ({ default: m.RoutinePage })));
const NewRoutinePage = lazy(() => import('./pages/RoutineEditor').then((m) => ({ default: m.NewRoutinePage })));
const EditRoutinePage = lazy(() => import('./pages/RoutineEditor').then((m) => ({ default: m.EditRoutinePage })));
const CommunicationsPage = lazy(() => import('./pages/Communications').then((m) => ({ default: m.CommunicationsPage })));
const ArchivePage = lazy(() => import('./pages/Archive').then((m) => ({ default: m.ArchivePage })));
const SettingsPage = lazy(() => import('./pages/Settings').then((m) => ({ default: m.SettingsPage })));
const OverviewPage = lazy(() => import('./pages/Overview').then((m) => ({ default: m.OverviewPage })));
const ReviewPage = lazy(() => import('./pages/Review').then((m) => ({ default: m.ReviewPage })));
const WaitingPage = lazy(() => import('./pages/Waiting').then((m) => ({ default: m.WaitingPage })));
const NotificationsPage = lazy(() => import('./pages/Notifications').then((m) => ({ default: m.NotificationsPage })));
const FocusPage = lazy(() => import('./pages/Focus').then((m) => ({ default: m.FocusPage })));
const WhatsNewPage = lazy(() => import('./pages/WhatsNew').then((m) => ({ default: m.WhatsNewPage })));
const SharePage = lazy(() => import('./pages/Share').then((m) => ({ default: m.SharePage })));
const AreasPage = lazy(() => import('./pages/Areas').then((m) => ({ default: m.AreasPage })));
const AreaPage = lazy(() => import('./pages/Areas').then((m) => ({ default: m.AreaPage })));
const PeoplePage = lazy(() => import('./pages/People').then((m) => ({ default: m.PeoplePage })));
const PersonPage = lazy(() => import('./pages/People').then((m) => ({ default: m.PersonPage })));
const CommitmentsPage = lazy(() => import('./pages/Commitments').then((m) => ({ default: m.CommitmentsPage })));
const TemplatesPage = lazy(() => import('./pages/Templates').then((m) => ({ default: m.TemplatesPage })));
const TemplatePage = lazy(() => import('./pages/Templates').then((m) => ({ default: m.TemplatePage })));
const UseTemplatePage = lazy(() => import('./pages/Templates').then((m) => ({ default: m.UseTemplatePage })));
const StarterPage = lazy(() => import('./pages/Templates').then((m) => ({ default: m.StarterPage })));
const WeeklyReviewPage = lazy(() => import('./pages/WeeklyReview').then((m) => ({ default: m.WeeklyReviewPage })));
const ProjectsPage = lazy(() => import('./pages/Projects').then((m) => ({ default: m.ProjectsPage })));
const ProjectPage = lazy(() => import('./pages/Projects').then((m) => ({ default: m.ProjectPage })));
const CalendarPage = lazy(() => import('./pages/Calendar').then((m) => ({ default: m.CalendarPage })));
const CapturePage = lazy(() => import('./pages/Capture').then((m) => ({ default: m.CapturePage })));
const InsightsPage = lazy(() => import('./pages/Insights').then((m) => ({ default: m.InsightsPage })));
const AskPage = lazy(() => import('./pages/Ask').then((m) => ({ default: m.AskPage })));
const SuggestionsPage = lazy(() => import('./pages/Suggestions').then((m) => ({ default: m.SuggestionsPage })));
const later = (page: ReactNode) => <Suspense fallback={<Loading label="Opening…" />}>{page}</Suspense>;

// The last profile this device saw, so the app can open offline (with this
// device's copy of your tasks). Holds your name, email and time settings only.
const BOOT_KEY = 'at.boot';
function cachedBoot(): Bootstrap | null {
  try { const v = localStorage.getItem(BOOT_KEY); return v ? (JSON.parse(v) as Bootstrap) : null; } catch { return null; }
}
function keepBoot(b: Bootstrap | null) {
  try { if (b) localStorage.setItem(BOOT_KEY, JSON.stringify(b)); else localStorage.removeItem(BOOT_KEY); } catch { /* private mode */ }
}

function Gate() {
  const status = useQuery({ queryKey: ['auth-status'], queryFn: () => api<AuthStatus>('/api/auth/status'), staleTime: Infinity, retry: false });
  const signedIn = status.data?.stage === 'signed_in';
  const boot = useQuery({ queryKey: ['bootstrap'], queryFn: () => api<Bootstrap>('/api/bootstrap'), enabled: signedIn, refetchInterval: 60_000 });

  useEffect(() => { if (boot.data) keepBoot(boot.data); }, [boot.data]);
  // a sign-out made offline is finished as soon as the server can be reached (src/session.ts)
  const [pendingOut, setPendingOut] = useState(signOutPending);
  useEffect(() => {
    if (!pendingOut) return;
    const finish = () => void api('/api/auth/logout', { body: {} }).then(() => { clearSignOutPending(); setPendingOut(false); void status.refetch(); }, () => undefined);
    finish();
    window.addEventListener('online', finish);
    return () => window.removeEventListener('online', finish);
  }, [pendingOut, status]);
  useEffect(() => { if (signedIn && !pendingOut) markVerified(); }, [signedIn, pendingOut, status.dataUpdatedAt]);
  // offline for too long since the server last said you're signed in: the copy goes, as when signed out
  const [stale] = useState(() => !!cachedBoot() && offlineTooLong());
  // Signed out by the server (the session expired or was revoked): this
  // device's copy of the account's tasks goes. Unsaved changes stay, to be sent
  // when you sign back in, and the sign-in screen says how many.
  const signedOut = pendingOut || (stale && !signedIn) || (!!status.data && !signedIn);
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    if (!signedOut) return;
    const prev = cachedBoot();
    keepBoot(null);
    void (async () => {
      // what this device couldn't save is sealed first (only the server, for this account, can open it), then the copy goes
      if (prev) { await sealRetained(prev.me.id, prev.outboxKey ?? '').catch(() => 0); await forgetCopy(prev.me.id); }
      const n = [...(await waitingByAccount()).values()].reduce((a, b) => a + b, 0);
      setWaiting(n);
    })();
  }, [signedOut]);
  useEffect(() => {
    const lost = () => { queryClient.removeQueries({ queryKey: ['bootstrap'] }); void status.refetch(); };
    const back = () => void status.refetch();
    window.addEventListener('auth:lost', lost);
    window.addEventListener('online', back);
    return () => { window.removeEventListener('auth:lost', lost); window.removeEventListener('online', back); };
  }, [status]);

  const offlineNow = (e: unknown) => e instanceof ApiError && (e.code === 'offline' || e.status >= 502);
  // Signed out (the server said so, or you did): sign in, and forget this device's profile.
  if (status.data && !signedIn) return <SignIn status={status.data} waiting={waiting} onDone={() => void status.refetch()} />;
  if (pendingOut || (stale && !signedIn)) {
    return (
      <div className="login"><div className="login-card">
        <div className="wordmark">ash<span>/tasks</span></div>
        <Empty icon={<CloudOff aria-hidden />} title={pendingOut ? 'Signing out' : 'Connect to open Ash Tasks'}
          action={<Button variant="primary" onClick={() => void status.refetch()}>Try again</Button>}>
          {pendingOut
            ? 'You signed out while offline. Ash Tasks finishes signing out when this device is back online, and stays closed until then.'
            : `This device hasn’t been online for over ${MAX_OFFLINE_DAYS} days, so its copy of your tasks was cleared. Connect to the internet and sign in to carry on.`}
        </Empty>
      </div></div>
    );
  }
  // Once the app is open it stays open while the connection comes and goes (or
  // a check is still running): it opens with this device's copy and catches up.
  // Unmounting it would drop the changes it's in the middle of sending.
  const saved = cachedBoot();
  const known = boot.data ?? saved;
  const hardError = (status.error && !offlineNow(status.error)) || (boot.error && !offlineNow(boot.error));
  if (known && !hardError) return <App boot={known} />;
  if (status.isPending || (signedIn && boot.isPending)) return <Loading label="Opening Ash Tasks…" height={480} />;
  if (status.error) {
    const offline = offlineNow(status.error);
    return (
      <div className="login"><div className="login-card">
        <div className="wordmark">ash<span>/tasks</span></div>
        {offline ? (
          <Empty icon={<CloudOff aria-hidden />} title="You’re offline" action={<Button variant="primary" onClick={() => void status.refetch()}>Try again</Button>}>
            Ash Tasks will reconnect when you’re back online. Nothing you’ve saved is lost: it’s kept on the server.
          </Empty>
        ) : <ErrorState error={status.error} retry={() => void status.refetch()} />}
      </div></div>
    );
  }
  if (boot.error) return <ErrorState error={boot.error} retry={() => void boot.refetch()} />;
  return <Loading height={480} />;
}

function App({ boot }: { boot: Bootstrap }) {
  return (
    <Routes>
      <Route element={<AppShell boot={boot} />}>
        <Route index element={<TodayPage />} />
        <Route path="inbox" element={<InboxPage />} />
        <Route path="upcoming" element={<UpcomingPage />} />
        <Route path="calendar" element={later(<CalendarPage />)} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="views/:id" element={<ViewPage />} />
        <Route path="projects" element={later(<ProjectsPage />)} />
        <Route path="projects/:id" element={later(<ProjectPage />)} />
        <Route path="areas" element={later(<AreasPage />)} />
        <Route path="areas/:id" element={later(<AreaPage />)} />
        <Route path="people" element={later(<PeoplePage />)} />
        <Route path="people/:id" element={later(<PersonPage />)} />
        <Route path="routines" element={later(<RoutinesPage />)} />
        <Route path="routines/new" element={later(<NewRoutinePage />)} />
        <Route path="routines/:id" element={later(<RoutinePage />)} />
        <Route path="routines/:id/edit" element={later(<EditRoutinePage />)} />
        <Route path="communications" element={later(<CommunicationsPage />)} />
        <Route path="archive" element={later(<ArchivePage />)} />
        <Route path="settings/*" element={later(<SettingsPage />)} />
        <Route path="whats-new" element={later(<WhatsNewPage />)} />
        <Route path="focus" element={later(<FocusPage />)} />
        <Route path="notifications" element={later(<NotificationsPage />)} />
        <Route path="overview" element={later(<OverviewPage />)} />
        <Route path="suggestions" element={later(<SuggestionsPage />)} />
        <Route path="capture" element={later(<CapturePage />)} />
        <Route path="ask" element={later(<AskPage />)} />
        <Route path="insights" element={later(<InsightsPage />)} />
        <Route path="review" element={later(<ReviewPage />)} />
        <Route path="review/week" element={later(<WeeklyReviewPage />)} />
        <Route path="waiting" element={later(<WaitingPage />)} />
        <Route path="share" element={later(<SharePage />)} />
        <Route path="commitments" element={later(<CommitmentsPage />)} />
        <Route path="templates" element={later(<TemplatesPage />)} />
        <Route path="templates/starters/:id" element={later(<StarterPage />)} />
        <Route path="templates/:id" element={later(<TemplatePage />)} />
        <Route path="templates/:id/use" element={later(<UseTemplatePage />)} />
        <Route path="*" element={<Empty title="That page doesn’t exist" action={<Link className="btn" to="/">Go to Today</Link>} />} />
      </Route>
    </Routes>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <ReauthProvider>
            <Gate />
          </ReauthProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err: unknown) => console.warn('[pwa] service worker not registered:', err));
  });
}
