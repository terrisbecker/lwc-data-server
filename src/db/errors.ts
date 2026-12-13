/**
 * drizzle-orm wraps driver errors as `Failed query: <the whole SQL>` with the
 * Postgres error as `cause`. For a migration that hides the useful part (a
 * `v3: ...` RAISE EXCEPTION message) under hundreds of lines of SQL. Returns the
 * innermost error.
 *
 * `cause` is read structurally: tsconfig targets ES2020, whose lib has no
 * `Error.cause` (see the note in src/http/api.error.ts).
 */
export function rootCause(err: unknown): unknown {
  let e = err;
  while (e instanceof Error && (e as { cause?: unknown }).cause !== undefined) {
    e = (e as { cause?: unknown }).cause;
  }
  return e;
}
