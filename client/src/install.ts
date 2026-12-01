// Installing the app: Chrome and Edge offer an install prompt (kept here from
// the moment the page loads, as the browser sends it only once); an iPhone
// installs from Safari's Share menu (Add to Home Screen), which is also the
// only way push notifications work there.

interface InstallPrompt extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

let deferred: InstallPrompt | null = null;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as InstallPrompt; for (const l of listeners) l(); });
  window.addEventListener('appinstalled', () => { deferred = null; for (const l of listeners) l(); });
}

export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
export const canPromptInstall = () => deferred !== null;
export function onInstallChange(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }

/** Show the browser's install prompt. True if you installed it. */
export async function promptInstall(): Promise<boolean> {
  const p = deferred;
  if (!p) return false;
  deferred = null;
  await p.prompt();
  const { outcome } = await p.userChoice;
  for (const l of listeners) l();
  return outcome === 'accepted';
}
