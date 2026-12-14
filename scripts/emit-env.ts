/**
 * Dummy environment for scripts/emit-openapi.ts, which builds the app only to read
 * its route definitions. Imported first, because src/db/index and the JWT middleware
 * check the environment when they load. Nothing here is ever connected to or signed with.
 */
process.env.DATABASE_URL ??= "postgres://emit@127.0.0.1:1/none";
process.env.DATABASE_SSL ??= "false";
process.env.JWT_SECRET ??= "emit-only";
