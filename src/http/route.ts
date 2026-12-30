import { createRoute, type RouteConfig } from "@hono/zod-openapi";
import type { Role } from "../db/schema";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../hono/env";
import { unsupportedMediaType } from "../hono/errors";
import { requireRole } from "../hono/middleware/require-role";
import { fail } from "../hono/respond";
import { errorEnvelope } from "../schemas/common";

/**
 * Every v3 route is declared here, so the role check and the spec can't drift:
 *
 *   - `role` adds requireRole(role) as route middleware. @hono/zod-openapi runs
 *     route middleware before its validators, so 401/403 still win over a 400.
 *   - the same `role` is written into the spec as `x-required-role`, with the
 *     bearer security requirement.
 *   - the standard error responses (400, 401, 403, 413, 415, 429, 500, as they
 *     apply) are added to the spec so clients and Schemathesis see every status the
 *     route can return. A route's own `responses` entry for the same status wins.
 */
export type RouteDefinition = Omit<RouteConfig, "middleware"> & { role?: Role };

const error = (description: string) => ({
  description,
  content: { "application/json": { schema: errorEnvelope } },
});

function standardErrors(def: RouteDefinition) {
  const hasBody = def.request?.body !== undefined;
  return {
    ...(def.request ? { 400: error("The request is not valid") } : {}),
    // jwtAuth runs on every /v1 route, public ones included: a token that is sent
    // but invalid or expired is a 401, never a guest.
    401: error(def.role ? "No valid bearer token" : "A bearer token was sent but is invalid or expired"),
    ...(def.role ? { 403: error(`Requires the ${def.role} role or higher`) } : {}),
    ...(hasBody
      ? {
          413: error("PAYLOAD_TOO_LARGE: the body is over the 1 MB limit"),
          415: error("UNSUPPORTED_MEDIA_TYPE: the body must be application/json"),
        }
      : {}),
    429: error("Rate limit exceeded"),
    500: error("Server error; quote the requestId"),
  };
}

/**
 * Hono's JSON validator only runs when the request says it is JSON, so a POST with
 * no body and no Content-Type would reach the handler as `{}`. A required body must
 * be JSON: anything else is a 415, after the role check.
 */
const requireJsonBody = createMiddleware<AppEnv>(async (c, next) => {
  if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(c.req.header("content-type") ?? "")) {
    return fail(c, unsupportedMediaType());
  }
  return next();
});

export function defineRoute<const R extends RouteDefinition>(def: R) {
  const { role, ...route } = def;
  const middleware = [
    ...(role ? [requireRole(role)] : []),
    ...(def.request?.body?.required ? [requireJsonBody] : []),
  ];
  return createRoute({
    ...route,
    responses: { ...standardErrors(def), ...route.responses } as R["responses"],
    ...(middleware.length > 0 ? { middleware } : {}),
    ...(role ? { security: [{ bearerAuth: [] }], "x-required-role": role } : {}),
  });
}
