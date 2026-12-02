// What goes in the error log: enough to find the fault, never your data.
// A Postgres error's message and detail can quote the values it was given
// (a task title, a token in a URL), so only its code, constraint, table and
// column are logged; other errors keep their name, a shortened message and
// where they were thrown.

export function errorSummary(err: unknown): string {
  if (!(err instanceof Error)) return typeof err === 'string' ? err.slice(0, 200) : 'unknown error';
  const e = err as Error & { code?: unknown; constraint?: unknown; table?: unknown; column?: unknown; severity?: unknown };
  if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) {
    return ['database error', e.code, e.constraint && `constraint ${String(e.constraint)}`, e.table && `table ${String(e.table)}`, e.column && `column ${String(e.column)}`]
      .filter(Boolean).join(', ');
  }
  const at = (e.stack ?? '').split('\n').slice(1, 3).map((l) => l.trim()).join(' ← ');
  return `${e.name}: ${e.message.slice(0, 200)}${at ? ` (${at})` : ''}`;
}

/** A request's route for the log: its pattern (/api/tasks/:id), never the address as sent (it can hold a secret). */
export const routeOf = (req: { method: string; routeOptions?: { url?: string } }) => `${req.method} ${req.routeOptions?.url ?? '(no route)'}`;
