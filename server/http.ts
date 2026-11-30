// Errors a person should see, and input validation with zod. Routes throw
// HttpError; the error handler in app.ts turns it into
// { error: { message, fields?, code? } } with its status.

import type { FastifyRequest } from 'fastify';
import type { z } from 'zod';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public fields?: Record<string, string>,
    public code?: string,
    public headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, fields?: Record<string, string>) => new HttpError(400, message, fields);
export const unauthorized = (message = 'Sign in to continue.', code = 'signed_out') => new HttpError(401, message, undefined, code);
export const forbidden = (message = "You can't do that.", code?: string) => new HttpError(403, message, undefined, code);
export const notFound = (what = 'That') => new HttpError(404, `${what} wasn't found.`, undefined, 'not_found');
export const conflict = (message: string, code = 'conflict') => new HttpError(409, message, undefined, code);
export const tooMany = (message: string, retryAfterSec: number) =>
  new HttpError(429, message, undefined, 'throttled', { 'retry-after': String(Math.max(1, Math.ceil(retryAfterSec))) });

/** Validate input against a schema; on failure, a 400 with a message per field. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const fields: Record<string, string> = {};
  for (const issue of r.error.issues) {
    const key = issue.path.join('.') || '_';
    fields[key] ??= issue.message;
  }
  throw badRequest('Check the highlighted fields.', fields);
}

/** The caller's address, from the proxy's header when behind one (Railway). */
export function clientIp(req: FastifyRequest): string {
  return (req.ip ?? '').slice(0, 64);
}

export function userAgent(req: FastifyRequest): string {
  return String(req.headers['user-agent'] ?? '').slice(0, 300);
}
