// Signing in: email and password, then a code from an authenticator app (or a
// passkey instead), or a passkey on its own. The first time, two-step
// verification is set up here (a QR code, one code to confirm, then ten
// recovery codes to keep).

import { useEffect, useState, type FormEvent } from 'react';
import { Copy, Download, FingerprintPattern as Fingerprint, KeyRound, ShieldCheck } from 'lucide-react';
import type { AuthStatus } from '../../../shared/api';
import { api, ApiError } from '../api';
import { Button, Field, FormError, fieldProps, useFieldId } from '../components/ui';
import { confirmWithPasskey, passkeysHere, signInWithPasskey } from '../passkeys';

export function SignIn({ status, onDone, waiting = 0 }: { status: AuthStatus; onDone: () => void; waiting?: number }) {
  return (
    <div className="login">
      <div className="login-card">
        <div className="wordmark">ash<span>/tasks</span></div>
        {waiting > 0 && (
          <p className="note warn" role="status" style={{ marginBottom: 18 }}>
            {waiting} change{waiting === 1 ? '' : 's'} made on this device {waiting === 1 ? 'hasn’t' : 'haven’t'} been saved yet. Sign in and {waiting === 1 ? 'it’s' : 'they’re'} sent straight away.
          </p>
        )}
        {status.stage === 'signed_out' && <PasswordStep onDone={onDone} />}
        {status.stage === 'needs_code' && <CodeStep email={status.email} passkeys={!!status.passkeys} onDone={onDone} />}
        {status.stage === 'needs_enrolment' && <EnrolStep onDone={onDone} />}
      </div>
    </div>
  );
}

function PasswordStep({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const emailId = useFieldId('email'), pwId = useFieldId('password');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const withPasskey = async () => {
    setKeyBusy(true);
    setKeyError(null);
    try { await signInWithPasskey(remember); onDone(); } catch (err) { setKeyError((err as Error).message); } finally { setKeyBusy(false); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/login', { body: { email, password, remember } });
      onDone();
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="stack s4" noValidate>
      <div><h1>Sign in</h1><p className="sub">Everything you’re responsible for, in one place.</p></div>
      <Field label="Email" htmlFor={emailId} error={error?.fields.email}>
        <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} {...fieldProps(emailId, error?.fields.email)} />
      </Field>
      <Field label="Password" htmlFor={pwId} error={error?.fields.password}>
        <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} {...fieldProps(pwId, error?.fields.password)} />
      </Field>
      <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />Keep me signed in on this device</label>
      {error && !Object.keys(error.fields).length && <FormError error={error} />}
      <Button type="submit" variant="primary block" busy={busy}>Continue</Button>
      {passkeysHere() && (
        <>
          <div className="or-line"><span>or</span></div>
          <Button type="button" variant="block" icon={<Fingerprint aria-hidden />} busy={keyBusy} onClick={() => void withPasskey()}>Sign in with a passkey</Button>
          {keyError && <p className="err" role="alert">{keyError}</p>}
        </>
      )}
    </form>
  );
}

function CodeStep({ email, passkeys, onDone }: { email?: string; passkeys: boolean; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const withPasskey = async () => {
    setKeyBusy(true);
    setKeyError(null);
    try { await confirmWithPasskey(); onDone(); } catch (err) { setKeyError((err as Error).message); } finally { setKeyBusy(false); }
  };
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const id = useFieldId('code');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/verify', { body: { code } });
      onDone();
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="stack s4" noValidate>
      <div><h1>Enter your code</h1><p className="sub">{recovery ? 'Use one of the recovery codes you saved. Each works once.' : `The 6-digit code from your authenticator app${email ? ` for ${email}` : ''}.`}</p></div>
      <Field label={recovery ? 'Recovery code' : 'Code'} htmlFor={id} error={error?.fields.code}>
        <input className={`input ${recovery ? '' : 'code'}`} autoFocus inputMode={recovery ? 'text' : 'numeric'} autoComplete="one-time-code"
          maxLength={recovery ? 20 : 6} value={code} onChange={(e) => setCode(recovery ? e.target.value : e.target.value.replace(/\D/g, ''))} {...fieldProps(id, error?.fields.code)} />
      </Field>
      {error && !error.fields.code && <FormError error={error} />}
      <Button type="submit" variant="primary block" busy={busy} disabled={!code}>Sign in</Button>
      {passkeys && passkeysHere() && (
        <>
          <Button type="button" variant="block" icon={<Fingerprint aria-hidden />} busy={keyBusy} onClick={() => void withPasskey()}>Use a passkey instead</Button>
          {keyError && <p className="err" role="alert">{keyError}</p>}
        </>
      )}
      <div className="row-flex" style={{ justifyContent: 'space-between' }}>
        <button type="button" className="link" onClick={() => { setRecovery(!recovery); setCode(''); setError(null); }}>
          {recovery ? 'Use a code from the app' : 'Use a recovery code'}
        </button>
        <button type="button" className="link" onClick={() => void api('/api/auth/logout', { body: {} }).then(onDone)}>Start again</button>
      </div>
    </form>
  );
}

function EnrolStep({ onDone }: { onDone: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; qrSvg: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const id = useFieldId('code');

  useEffect(() => {
    api<{ secret: string; qrSvg: string; uri: string }>('/api/auth/enrol/start', { body: {} }).then(setSetup).catch((err: unknown) => setError(err as ApiError));
  }, []);

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ recoveryCodes: string[] }>('/api/auth/enrol/confirm', { body: { code } });
      setCodes(r.recoveryCodes);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };

  if (codes) {
    const text = `Ash Tasks recovery codes\nEach works once, if you lose your authenticator app.\n\n${codes.join('\n')}\n`;
    return (
      <div className="stack s4">
        <div><h1>Save your recovery codes</h1><p className="sub">If you ever lose your phone, each of these signs you in once. Keep them in your password manager. They won’t be shown again.</p></div>
        <ul className="codes" aria-label="Recovery codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
        <div className="row-flex">
          <Button variant="sm" icon={<Copy aria-hidden />} onClick={() => void navigator.clipboard?.writeText(text)}>Copy</Button>
          <Button variant="sm" icon={<Download aria-hidden />} onClick={() => downloadText('ash-tasks-recovery-codes.txt', text)}>Download</Button>
        </div>
        <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I’ve saved these codes somewhere safe</label>
        <Button variant="primary block" disabled={!saved} onClick={onDone}>Continue</Button>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void confirm(e)} className="stack s4" noValidate>
      <div><h1>Set up two-step sign-in</h1><p className="sub">Ash Tasks holds personal details, so signing in needs your password and a code from an authenticator app (1Password, Google Authenticator, Authy…).</p></div>
      {setup ? (
        <>
          <div className="qr" role="img" aria-label="QR code to add Ash Tasks to your authenticator app" dangerouslySetInnerHTML={{ __html: setup.qrSvg }} />
          <details>
            <summary className="link" style={{ display: 'inline' }}>Can’t scan? Enter the key instead</summary>
            <div className="secret-box" style={{ marginTop: 10 }} aria-label="Setup key">{setup.secret}</div>
          </details>
          <Field label="Code from the app" htmlFor={id} error={error?.fields.code} help="After scanning, your app shows a 6-digit code that changes every 30 seconds.">
            <input className="input code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} {...fieldProps(id, error?.fields.code)} />
          </Field>
          {error && !error.fields.code && <FormError error={error} />}
          <Button type="submit" variant="primary block" busy={busy} disabled={code.length !== 6} icon={<ShieldCheck aria-hidden />}>Turn on two-step sign-in</Button>
        </>
      ) : error ? <FormError error={error} /> : <p className="muted"><KeyRound size={16} aria-hidden /> Preparing…</p>}
    </form>
  );
}

export function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
