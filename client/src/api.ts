// The one way the client talks to the server (SCALE Media's pattern). Every
// request carries the CSRF header; errors carry per-field messages so forms can
// show them beside the right input. Nothing is reported as saved until the
// server has answered.

import { QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { CSRF_HEADER, type ApiErrorBody } from '../../shared/api';

export class ApiError extends Error {
  constructor(public status: number, message: string, public fields: Record<string, string> = {}, public code?: string) {
    super(message);
  }
}

type Body = Record<string, unknown> | unknown[];

export async function api<T>(path: string, opts: { method?: string; body?: Body; raw?: Blob; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined || opts.raw ? 'POST' : 'GET');
  const headers: Record<string, string> = { ...(opts.headers ?? {}), [CSRF_HEADER]: '1' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.raw) headers['content-type'] = 'application/octet-stream';
  let res: Response;
  try {
    res = await fetch(path, {
      method, headers, credentials: 'same-origin', signal: opts.signal,
      body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    // "nothing was saved" only where something was being saved
    throw new ApiError(0, `Couldn’t reach the server. Check your connection and try again.${method === 'GET' ? '' : ' Nothing was saved.'}`, {}, 'offline');
  }
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const e = (data as ApiErrorBody | null)?.error;
    if (res.status === 401 && !path.startsWith('/api/auth/')) window.dispatchEvent(new Event('auth:lost'));
    const fallback = res.status >= 502 && res.status <= 504 ? 'The server is restarting or busy. Wait a moment and try again.' : `Request failed (${res.status}).`;
    throw new ApiError(res.status, e?.message ?? fallback, e?.fields ?? {}, e?.code);
  }
  return data as T;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
      refetchOnWindowFocus: true,
    },
  },
});

/** A save that refreshes every screen afterwards, so lists and counts never disagree. */
export function useSave<TVars, TOut>(fn: (vars: TVars) => Promise<TOut>, opts: { onSuccess?: (out: TOut, vars: TVars) => void } = {}) {
  const qc = useQueryClient();
  return useMutation<TOut, ApiError, TVars>({
    mutationFn: fn,
    onSuccess: async (out, vars) => {
      await qc.invalidateQueries();
      opts.onSuccess?.(out, vars);
    },
  });
}
