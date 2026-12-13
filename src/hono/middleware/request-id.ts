import { randomUUID } from "crypto";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";

/**
 * A client-supplied id is only honored if it looks like an opaque token. Anything
 * else is replaced: an unbounded or newline-bearing value would otherwise let a
 * caller forge entries in the structured log.
 */
export const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Assigns a correlation id to every request and echoes it as `X-Request-Id`. First
 * in the chain, so every later failure (cors, rate limit, body limit, validation)
 * carries an id the caller can quote back.
 */
export const requestId = createMiddleware<AppEnv>(async (c, next) => {
  const supplied = c.req.header("x-request-id");
  const id = supplied !== undefined && SAFE_REQUEST_ID.test(supplied) ? supplied : randomUUID();
  c.set("requestId", id);
  c.header("X-Request-Id", id);
  await next();
  // An error response is built after the header was set; make sure it carries it.
  c.res.headers.set("X-Request-Id", id);
});
