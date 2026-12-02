// What the client and server agree on: header names, limits and the JSON shapes
// of the API. Imported by both sides; imports nothing from either.

/**
 * Every state-changing request made with the session cookie must carry this
 * header. A form on another site can't send a custom header, so its absence
 * marks a cross-site request (with SameSite=Lax and the Origin check).
 */
export const CSRF_HEADER = 'x-ash-tasks';

/** A request's idempotency key: a replayed request answers with its first response. */
export const IDEMPOTENCY_HEADER = 'idempotency-key';

export const SESSION_COOKIE = 'ash_tasks_session';

export const TOKEN_SCOPES = ['capture', 'read', 'write', 'backup'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export type AuthStage = 'signed_out' | 'needs_code' | 'needs_enrolment' | 'signed_in';

export interface AuthStatus {
  stage: AuthStage;
  email?: string;
  /** at the code step: whether a passkey can be used instead */
  passkeys?: boolean;
}

/** A passkey you've added (Settings → Security). */
export interface PasskeyInfo {
  id: number;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** kept in a password manager or account and synced across your devices (rather than on one device) */
  synced: boolean;
  backedUp: boolean;
}

export interface Me {
  id: number;
  email: string;
  displayName: string;
  homeTz: string;
  currentTz: string;
  dayRollover: string; // 'HH:MM'
  weekStart: number; // 0 = Sunday
  totpEnabled: boolean;
  recoveryCodesLeft: number;
  /** how long a trusted device stays signed in after its last use */
  trustedDays: number;
  /** how many passkeys you've added */
  passkeys: number;
}

export interface Bootstrap {
  me: Me;
  /** your account's public key for sealing unsaved changes if the server signs this device out (shared/outbox-seal.ts) */
  outboxKey: string;
  /** the logical date right now, in the person's current zone */
  today: string;
  serverTime: string;
  version: string;
}

export interface SessionInfo {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  userAgent: string;
  ip: string;
  /** "Keep me signed in on this device": signed in for your trusted days from its last use */
  trusted: boolean;
  /** the password was entered here but not yet the code (it ends by itself after 10 minutes) */
  partial: boolean;
}

export interface ApiTokenInfo {
  id: number;
  name: string;
  prefix: string;
  scopes: TokenScope[];
  createdAt: string;
  lastUsedAt: string | null;
  /** when it stops working (null: until you revoke it) */
  expiresAt: string | null;
}

export interface BackupInfo {
  id: number;
  createdAt: string;
  reason: string;
  sizeBytes: number;
  pinned: boolean;
  keyId: string;
  offsiteAt: string | null;
  offsiteError: string | null;
}

/** One run of the off-site cleanup (plan.md R33): what it did, or why it kept everything. */
export interface CleanupRunInfo {
  at: string;
  mode: 'on' | 'dry-run';
  outcome: 'done' | 'kept_all' | 'failed' | 'skipped';
  reason: string | null;
  counts: Record<string, number>;
  decisions?: { key: string; kind: 'snapshot' | 'file'; action: 'deleted' | 'would_delete' | 'kept' | 'failed'; reason: string }[];
}

export interface BackupStatus {
  backups: BackupInfo[];
  offsite: {
    configured: boolean; lastCopyAt: string | null; lastError: string | null; stale: boolean;
    /** how long off-site snapshots are kept, the safety period after, and whether cleanup deletes, only decides, or is off */
    retentionDays: number | null; safetyDays: number; cleanup: 'on' | 'dry-run' | 'off' | null;
    lastCleanup: CleanupRunInfo | null;
  };
}

export interface UndoResult {
  undone: number;
  skipped: { entity: string; field: string; reason: string }[];
}

export interface ApiErrorBody {
  error: { message: string; fields?: Record<string, string>; code?: string };
}

/** Settings → Status: what needs you (server/status.ts). */
export type StatusState = 'ok' | 'attention' | 'off';
export interface StatusItem {
  id: string;
  group: 'Backups' | 'Background jobs' | 'Connections' | 'Notifications' | 'AI';
  state: StatusState;
  title: string;
  /** what's happening, and what to do when it needs you */
  detail: string;
  /** when it last worked (or last failed, for a failure), if known */
  at: string | null;
  /** where in the app to fix it */
  link: string | null;
}
export interface SystemStatus { checkedAt: string; version: string; schemaVersion: string; attention: number; items: StatusItem[] }
