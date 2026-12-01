// The small shared pieces every page uses (SCALE Media's kit, trimmed):
// Button, Panel, PageHead, Field, Dialog, toasts (with an action, for Undo),
// Empty, Loading, ErrorState, FormError.

import { createContext, forwardRef, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { AlertCircle, Check, LoaderCircle, X } from 'lucide-react';
import { ApiError } from '../api';

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; busy?: boolean; icon?: ReactNode };

export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button({ variant = '', busy, icon, children, className = '', disabled, type = 'button', ...rest }, ref) {
  return (
    <button ref={ref} type={type} className={`btn ${variant} ${className}`.trim()} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <LoaderCircle className="spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

export function PageHead({ title, sub, tools, crumbs }: { title: ReactNode; sub?: ReactNode; tools?: ReactNode; crumbs?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        {crumbs && <div className="crumbs">{crumbs}</div>}
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {tools && <div className="head-tools">{tools}</div>}
    </header>
  );
}

export function Panel({ title, sub, tools, children, className = '', label }: { title?: ReactNode; sub?: ReactNode; tools?: ReactNode; children: ReactNode; className?: string; label?: string }) {
  return (
    <section className={`panel ${className}`.trim()} aria-label={label ?? (typeof title === 'string' ? title : undefined)}>
      {(title || tools) && (
        <div className="panel-head">
          {title && <h2>{title}</h2>}
          {tools && <div className="tools">{tools}</div>}
          {sub && <p className="sub">{sub}</p>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Field({ label, help, error, optional, children, htmlFor }: { label: ReactNode; help?: ReactNode; error?: string; optional?: boolean; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}{optional && <span className="opt">optional</span>}</label>
      {children}
      {error ? <span className="err" id={htmlFor ? `${htmlFor}-err` : undefined}><AlertCircle aria-hidden />{error}</span> : help ? <span className="help">{help}</span> : null}
    </div>
  );
}

export const fieldProps = (id: string, error?: string) => ({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? `${id}-err` : undefined });
export const useFieldId = (name: string) => `${name}-${useId().replace(/:/g, '')}`;

export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : 'Something went wrong.';
  return <div className="form-error" role="alert"><AlertCircle aria-hidden /><span>{msg}</span></div>;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty">{icon}<b>{title}</b>{children && <p>{children}</p>}{action}</div>;
}

export function Loading({ label = 'Loading…', height = 240 }: { label?: string; height?: number }) {
  return <div className="loading" style={{ minHeight: height }} role="status">{label}</div>;
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const msg = error instanceof ApiError ? error.message : 'Something went wrong loading this.';
  return <Empty icon={<AlertCircle aria-hidden />} title="This didn’t load" action={retry ? <Button onClick={retry}>Try again</Button> : undefined}>{msg}</Empty>;
}

/** A modal on the native <dialog> element: focus is trapped and Escape closes it. */
export function Dialog({ open, onClose, title, sub, children, footer }: { open: boolean; onClose: () => void; title: ReactNode; sub?: ReactNode; children?: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-labelledby="dialog-title">
      {open && (
        <div className="dialog-body">
          <div className="dialog-head"><h2 id="dialog-title">{title}</h2>{sub && <p>{sub}</p>}</div>
          {children}
          {footer && <div className="dialog-foot">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

// ── toasts ────────────────────────────────────────────────────────────────

interface Toast { id: number; message: string; kind: 'ok' | 'error'; action?: { label: string; run: () => void } }
const ToastCtx = createContext<(t: Omit<Toast, 'id'>) => void>(() => undefined);
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((t: Omit<Toast, 'id'>) => {
    const id = Date.now() + Math.random();
    setToasts((list) => [...list.slice(-2), { ...t, id }]);
    window.setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), t.action ? 10_000 : 5_000);
  }, []);
  const dismiss = (id: number) => setToasts((list) => list.filter((x) => x.id !== id));
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>
            {t.kind === 'error' ? <AlertCircle aria-hidden /> : <Check aria-hidden />}
            <span className="msg">{t.message}</span>
            {t.action && <Button variant="sm salmon" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</Button>}
            <button className="x" onClick={() => dismiss(t.id)} aria-label="Dismiss"><X size={16} aria-hidden /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  return online;
}
