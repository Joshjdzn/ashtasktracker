// Sensitive actions (downloading or restoring a backup, creating an API token,
// new recovery codes) need a code from the last ten minutes. withReauth runs an
// action; if the server answers "reauth", it asks for a code, confirms it, and
// runs the action again.

import { createContext, useCallback, useContext, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from './api';
import { Button, Dialog, Field, fieldProps, FormError, useFieldId } from './components/ui';

type Run = <T>(action: () => Promise<T>) => Promise<T>;
const Ctx = createContext<Run>((a) => a());
export const useReauth = () => useContext(Ctx);

export function ReauthProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const pending = useRef<{ resolve: () => void; reject: (e: unknown) => void } | null>(null);
  const id = useFieldId('reauth');

  const ask = () => new Promise<void>((resolve, reject) => {
    pending.current = { resolve, reject };
    setCode('');
    setError(null);
    setOpen(true);
  });

  const run: Run = useCallback(async (action) => {
    try {
      return await action();
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'reauth')) throw err;
      await ask();
      return action();
    }
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/auth/reauth', { body: { code } });
      setOpen(false);
      pending.current?.resolve();
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };
  const cancel = () => {
    setOpen(false);
    pending.current?.reject(new ApiError(403, 'Cancelled.', {}, 'cancelled'));
  };

  return (
    <Ctx.Provider value={run}>
      {children}
      <Dialog open={open} onClose={cancel} title="Confirm it’s you" sub="Enter the code from your authenticator app (or a recovery code) to continue.">
        <form onSubmit={(e) => void submit(e)} className="stack s4">
          <Field label="Code" htmlFor={id} error={error?.fields.code}>
            <input className="input code" autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={20} value={code}
              onChange={(e) => setCode(e.target.value)} {...fieldProps(id, error?.fields.code)} />
          </Field>
          {error && !error.fields.code && <FormError error={error} />}
          <div className="dialog-foot">
            <Button variant="ghost" onClick={cancel}>Cancel</Button>
            <Button type="submit" variant="primary" busy={busy} disabled={!code}>Confirm</Button>
          </div>
        </form>
      </Dialog>
    </Ctx.Provider>
  );
}
