import { createRoute, type RouteConfig } from "@hono/zod-openapi";
import type { Role } from "../db/schema";
import { requireRole } from "../hono/middleware/require-role";
import { errorEnvelope } from "../schemas/common";

/**
 * Every v3 route is declared here, so the role check and the spec can't drift:
 *
 *   - `role` adds requireRole(role) as route middleware. @hono/zod-openapi runs
 *     route middleware before its validators, so 401/403 still win over a 400.
 *   - the same `role` is written into the spec as `x-required-role`, with the
 *     bearer security requirement.
 *   - the standard error responses (400, 401, 403, 429, 500) are added to the spec
 *     so clients and Schemathesis see every status the route can return. A route's
 *     own `responses` entry for the same status wins.
 */
export type RouteDefinition = Omit<RouteConfig, "middleware" | "security"> & { role?: Role };

const error = (description: string) => ({
  description,
  content: { "application/json": { schema: errorEnvelope } },
});

function standardErrors(def: RouteDefinition) {
  return {
    ...(def.request ? { 400: error("The request is not valid") } : {}),
    ...(def.role
      ? {
          401: error("No valid bearer token"),
          403: error(`Requires the ${def.role} role or higher`),
        }
      : {}),
    429: error("Rate limit exceeded"),
    500: error("Server error; quote the requestId"),
  };
}

export function defineRoute<const R extends RouteDefinition>(def: R) {
  const { role, ...route } = def;
  return createRoute({
    ...route,
    responses: { ...standardErrors(def), ...route.responses } as R["responses"],
    ...(role
      ? {
          middleware: [requireRole(role)] as const,
          security: [{ bearerAuth: [] }],
          "x-required-role": role,
        }
      : {}),
  });
}
