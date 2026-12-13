import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ApiError } from "../http/api.error";
import type { ErrorCode } from "../http/error.codes";
import type { AppEnv } from "./env";

/**
 * The only place a v3 response body is shaped (the Hono port of
 * src/http/respond.ts). Same envelope, same omission rules:
 *
 *   success: { data, message?, meta? }
 *   error:   { error: { message, code, details?, requestId } }
 *
 * `message` and `meta` are left out entirely when undefined.
 */

export type Meta = Record<string, unknown>;

export interface SuccessEnvelope<T> {
  data: T;
  message?: string;
  meta?: Meta;
}

export interface ErrorEnvelope {
  error: {
    message: string;
    code: ErrorCode;
    details?: unknown;
    requestId: string;
  };
}

type Ctx = Context<AppEnv>;

function envelope<T>(data: T, message?: string, meta?: Meta): SuccessEnvelope<T> {
  const body: SuccessEnvelope<T> = { data };
  if (message !== undefined) body.message = message;
  if (meta !== undefined) body.meta = meta;
  return body;
}

/** The envelope's type, with `meta` typed when one is passed (so typed routes can declare it). */
type Enveloped<T, M extends Meta | undefined> = { data: T; message?: string } & (M extends Meta
  ? { meta: M }
  : {});

export function ok<T, M extends Meta | undefined = undefined>(c: Ctx, data: T, message?: string, meta?: M) {
  return c.json(envelope(data, message, meta) as Enveloped<T, M>, 200);
}

export function created<T, M extends Meta | undefined = undefined>(
  c: Ctx,
  data: T,
  message?: string,
  meta?: M,
) {
  return c.json(envelope(data, message, meta) as Enveloped<T, M>, 201);
}

/** 204 has no body, so it takes no message. X-Request-Id still goes out. */
export function noContent(c: Ctx) {
  return c.body(null, 204);
}

/**
 * A page of a cursor-paginated list. `meta.count` is the length of this page (not a
 * total); `meta.next_cursor` is null on the last page.
 */
export function list<T, M extends Meta = {}>(
  c: Ctx,
  rows: T[],
  page: { next_cursor: string | null },
  message?: string,
  meta?: M,
) {
  const body: { data: T[]; message?: string; meta: { count: number; next_cursor: string | null } & M } = {
    data: rows,
    meta: { count: rows.length, next_cursor: page.next_cursor, ...(meta as M) },
  };
  if (message !== undefined) body.message = message;
  return c.json(body, 200);
}

export function errorBody(err: ApiError, requestId: string): ErrorEnvelope {
  const body: ErrorEnvelope = {
    error: { message: err.publicMessage, code: err.code, requestId },
  };
  // `details` is client-safe context only, and never set on 5xx.
  if (err.details !== undefined && err.status < 500) body.error.details = err.details;
  return body;
}

/**
 * Error responder, used by onError, notFound and the middleware that answers
 * directly (jwtAuth, requireRole, the rate limiters, bodyLimit).
 */
export function fail(c: Ctx, err: ApiError) {
  return c.json(errorBody(err, c.get("requestId")), err.status as ContentfulStatusCode);
}
