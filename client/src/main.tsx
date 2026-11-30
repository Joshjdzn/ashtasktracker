import { StrictMode, useEffect } from 'react';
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
import { AppShell } from './components/Shell';
import { Button, Empty, ErrorState, Loading, ToastProvider } from './components/ui';
import { ReauthProvider } from './reauth';
import { SignIn } from './pages/SignIn';
import { TodayPage } from './pages/Today';
import { SettingsPage } from './pages/Settings';
import { WhatsNewPage } from './pages/WhatsNew';

function Gate() {
  const status = useQuery({ queryKey: ['auth-status'], queryFn: () => api<AuthStatus>('/api/auth/status'), staleTime: Infinity, retry: false });
  const signedIn = status.data?.stage === 'signed_in';
  const boot = useQuery({ queryKey: ['bootstrap'], queryFn: () => api<Bootstrap>('/api/bootstrap'), enabled: signedIn, refetchInterval: 60_000 });

  useEffect(() => {
    const lost = () => { queryClient.removeQueries({ queryKey: ['bootstrap'] }); void status.refetch(); };
    const back = () => void status.refetch();
    window.addEventListener('auth:lost', lost);
    window.addEventListener('online', back);
    return () => { window.removeEventListener('auth:lost', lost); window.removeEventListener('online', back); };
  }, [status]);

  if (status.isPending) return <Loading label="Opening Ash Tasks…" height={480} />;
  if (status.error) {
    const offline = status.error instanceof ApiError && status.error.code === 'offline';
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
  if (!signedIn) return <SignIn status={status.data} onDone={() => void status.refetch()} />;
  if (boot.isPending) return <Loading height={480} />;
  if (boot.error) return <ErrorState error={boot.error} retry={() => void boot.refetch()} />;

  return (
    <Routes>
      <Route element={<AppShell boot={boot.data} />}>
        <Route index element={<TodayPage />} />
        <Route path="settings/*" element={<SettingsPage />} />
        <Route path="whats-new" element={<WhatsNewPage />} />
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
