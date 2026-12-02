// Passkeys on this device (R14): the browser makes and uses them (through
// SimpleWebAuthn's browser helpers); the server checks every answer
// (server/auth/passkeys.ts). The browser's own errors are put in plain words.

import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import type { PasskeyInfo } from '../../shared/api';
import { api, ApiError } from './api';

/** Whether this browser can use passkeys at all. */
export const passkeysHere = () => browserSupportsWebAuthn();

function plain(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  const name = (err as { name?: string } | null)?.name;
  const say = (m: string) => new ApiError(0, m, {}, 'passkey');
  if (name === 'NotAllowedError' || name === 'AbortError') return say('The passkey wasn’t used. Try again when you’re ready.');
  if (name === 'InvalidStateError') return say('This device already has a passkey for Ash Tasks.');
  if (name === 'SecurityError') return say('Passkeys only work at this app’s own https address.');
  return say('This device couldn’t use a passkey just now.');
}

/** Make a passkey here and add it: with a code from your authenticator app (or a recovery code), typed for it. */
export async function addPasskey(code: string, name?: string): Promise<{ passkeys: PasskeyInfo[] }> {
  const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>('/api/passkeys/options', { body: { code } });
  let response: unknown;
  try { response = await startRegistration({ optionsJSON }); } catch (err) { throw plain(err); }
  return api<{ passkeys: PasskeyInfo[] }>('/api/passkeys', { body: { response, ...(name ? { name } : {}) } });
}

/** Sign in with a passkey (no password: the passkey is both factors). */
export async function signInWithPasskey(remember: boolean): Promise<void> {
  const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>('/api/auth/passkey/options', { body: { purpose: 'login' } });
  let response: unknown;
  try { response = await startAuthentication({ optionsJSON }); } catch (err) { throw plain(err); }
  await api('/api/auth/passkey', { body: { purpose: 'login', response, remember } });
}

/** Use a passkey instead of a code: at the code step, or to confirm it's you before something sensitive. */
export async function confirmWithPasskey(): Promise<void> {
  const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>('/api/auth/passkey/options', { body: { purpose: 'confirm' } });
  let response: unknown;
  try { response = await startAuthentication({ optionsJSON }); } catch (err) { throw plain(err); }
  await api('/api/auth/passkey', { body: { purpose: 'confirm', response } });
}
