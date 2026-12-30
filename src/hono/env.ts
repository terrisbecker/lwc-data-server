import type { Db } from "../db/index";
import type { Role } from "../db/schema";
import type { Storage } from "../storage";

/** The caller, as jwtAuth reads it from a valid token. Absent for a guest. */
export interface AuthUser {
  id: string;
  email: string;
  role: Role;
}

/**
 * The Hono environment shared by every v3 route and middleware. `requestId` is set
 * by the first middleware, so it is present on every request. `db` is the Drizzle
 * client createApp was given (tests pass one per test database); `storage` likewise
 * (tests pass a stub).
 */
export interface AppEnv {
  Variables: {
    requestId: string;
    user: AuthUser | undefined;
    db: Db;
    storage: Storage;
  };
}
