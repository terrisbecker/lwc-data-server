import { createMiddleware } from "hono/factory";
import { ForbiddenError, UnauthorizedError } from "../../http/api.error";
import type { Role } from "../../db/schema";
import type { AppEnv } from "../env";
import { fail } from "../respond";

// Keyed by the schema's Role enum, so a new role is a compile error here until it
// gets a level.
const ROLE_LEVEL: Record<Role, number> = {
  volunteer: 1,
  admin: 2,
};

/**
 * Minimum role for a route. 401 for a guest, 403 below the level.
 * defineRoute (src/http/route.ts) adds it ahead of validation, so 401/403 win over 400.
 *
 *   requireRole("volunteer") → volunteer and admin
 *   requireRole("admin")     → admin only
 */
export function requireRole(minimum: Role) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const user = c.get("user");
    if (!user) return fail(c, new UnauthorizedError("Unauthorized"));
    if ((ROLE_LEVEL[user.role] ?? 0) < ROLE_LEVEL[minimum]) {
      return fail(c, new ForbiddenError("Forbidden"));
    }
    return next();
  });
}
