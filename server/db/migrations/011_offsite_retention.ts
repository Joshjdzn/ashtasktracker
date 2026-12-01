// Off-site retention (plan.md R33): snapshots in the bucket are kept for the
// retention you set (BACKUP_OFFSITE_RETENTION_DAYS, 90 by default), and an
// attachment file there is deleted only when nothing kept could need it.
//
// - backups.blob_refs: the attachment content (SHA-256) each local snapshot's
//   rows name, recorded when it's taken (older snapshots are read instead).
// - backup_ops: a snapshot, restore or upload in progress. Cleanup never runs
//   while one is open, and checks again before every deletion.
// - offsite_snapshots: what each snapshot in the bucket names, recorded when
//   it's uploaded or read back from the bucket itself (never assumed).
// - offsite_files: each attachment file seen in the bucket, since when nothing
//   has needed it, and any failed deletion (retried on the next run).
// - offsite_cleanup_runs: the audit of every run, dry runs included: what was
//   deleted, what was kept and why.
//
// All are bookkeeping about the backups themselves, so none is in a snapshot.
export default /* sql */ `
ALTER TABLE backups ADD COLUMN IF NOT EXISTS blob_refs text[];

CREATE TABLE IF NOT EXISTS backup_ops (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('snapshot','restore','offsite_upload')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);
CREATE INDEX IF NOT EXISTS backup_ops_open ON backup_ops (started_at) WHERE finished_at IS NULL;

CREATE TABLE IF NOT EXISTS offsite_snapshots (
  key           text PRIMARY KEY,
  created_at    timestamptz NOT NULL,
  blob_refs     text[] NOT NULL,
  refs_from     text NOT NULL CHECK (refs_from IN ('upload','read')),
  seen_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);

CREATE TABLE IF NOT EXISTS offsite_files (
  key                 text PRIMARY KEY,
  first_seen_at       timestamptz NOT NULL DEFAULT now(),
  unreferenced_since  timestamptz,
  attempts            integer NOT NULL DEFAULT 0,
  last_error          text,
  deleted_at          timestamptz
);

CREATE TABLE IF NOT EXISTS offsite_cleanup_runs (
  id              bigserial PRIMARY KEY,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  mode            text NOT NULL CHECK (mode IN ('on','dry-run')),
  retention_days  integer NOT NULL,
  safety_days     integer NOT NULL,
  outcome         text NOT NULL CHECK (outcome IN ('done','kept_all','failed')),
  reason          text,
  counts          jsonb NOT NULL DEFAULT '{}',
  details         jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS offsite_cleanup_runs_recent ON offsite_cleanup_runs (started_at DESC);
`;
