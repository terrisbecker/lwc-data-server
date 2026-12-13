import { z } from "@hono/zod-openapi";
import { ErrorCodes } from "../http/error.codes";
import { ROLES } from "../db/schema";

/**
 * Shared Zod primitives for the v3 contract (CHANGELOG-v3.md §2). Request bodies
 * are built with z.strictObject so an unknown property is a 400.
 */

/** A calendar date with no time zone: "YYYY-MM-DD". */
export const dateOnly = z.iso.date().openapi({ example: "2026-07-14" });

/** A point in time, ISO-8601 with an explicit offset ("Z" or "+hh:mm"). */
export const instant = z.iso.datetime({ offset: true }).openapi({ example: "2026-07-14T17:30:00.000Z" });

/**
 * An instant as returned by the API. Drizzle gives a Date; JSON serialisation turns
 * it into the ISO string the spec documents.
 */
export const instantOut = z
  .date()
  .transform((d) => d.toISOString())
  .pipe(z.string())
  .openapi({ type: "string", format: "date-time", example: "2026-07-14T17:30:00.000Z" });

/**
 * A nullable instant as returned by the API. Its own schema, not
 * `instantOut.nullable()`: instantOut's explicit `type: "string"` override would
 * hide the null from the spec.
 */
export const nullableInstantOut = z
  .date()
  .nullable()
  .transform((d) => (d === null ? null : d.toISOString()))
  .pipe(z.string().nullable())
  .openapi({ type: ["string", "null"], format: "date-time", example: "2026-07-14T17:30:00.000Z" });

/**
 * Free text from a client. Postgres can't store U+0000 in a text column, so a NUL
 * character is a 400 here rather than a 500 from the database. A `pattern`, so the
 * spec (and Schemathesis) see the rule.
 */
export const text = () => z.string().regex(/^[^\u0000]*$/, { message: "must not contain NUL characters" });

/** A decimal as a JSON number. A numeric string ("7.2") is rejected. */
export const decimal = z.number();

export const uuid = z.uuid();

/** Photo upload ids: at most 10, each a UUID. Existence is checked by the service. */
export const uuidArray = z.array(z.uuid()).max(10);

export const role = z.enum(ROLES).openapi("Role");

/** `?flag=true|false` → boolean. Anything else is a 400. */
export const boolQuery = z
  .enum(["true", "false"])
  .transform((v) => v === "true")
  .openapi({ type: "string", enum: ["true", "false"] });

/** `{id}` path parameter. A malformed id is 400 INVALID_ID "Invalid id". */
export const idParam = z.object({
  id: z.uuid().openapi({ param: { name: "id", in: "path" }, example: "3f0b6c2e-8d1a-4f6b-9a51-2c7e9e0d4b11" }),
});

// ---------- envelopes ----------

export const errorCode = z.enum(Object.values(ErrorCodes) as [string, ...string[]]).openapi("ErrorCode");

export const errorEnvelope = z
  .object({
    error: z.object({
      message: z.string(),
      code: errorCode,
      details: z.unknown().optional(),
      requestId: z.string(),
    }),
  })
  .openapi("ErrorEnvelope");

/** `{ data, message? }` around a single object. */
export function envelope<T extends z.ZodType>(data: T) {
  return z.object({ data, message: z.string().optional() });
}

export const listMeta = z
  .object({
    count: z.int().openapi({ description: "Rows in this page" }),
    next_cursor: z.string().nullable().openapi({ description: "Pass as ?cursor for the next page; null on the last page" }),
  })
  .openapi("ListMeta");

/** `{ data: [...], message?, meta: { count, next_cursor } }`. */
export function listEnvelope<T extends z.ZodType>(item: T) {
  return z.object({ data: z.array(item), message: z.string().optional(), meta: listMeta });
}
