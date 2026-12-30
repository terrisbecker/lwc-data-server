import { z } from "@hono/zod-openapi";
import { and, desc, eq, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { BadRequestError } from "./api.error";
import { ErrorCodes } from "./error.codes";

/**
 * Cursor pagination (CHANGELOG-v3.md §2): `?limit` (1–1000, default 100) and
 * `?cursor`, newest first. The cursor is opaque to clients: base64url JSON
 * `{ k, id }`, the sort key and id of the last row on the page.
 *
 * The keyset order is `(key DESC [NULLS LAST], id DESC)`, which must match the
 * list indexes in src/db/schema.ts.
 */

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 1000;

export const paginationQuery = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .default(DEFAULT_LIMIT)
    .openapi({ type: "integer", minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT }),
  cursor: z.string().min(1).optional().openapi({ description: "meta.next_cursor from the previous page" }),
});

export type KeyValue = string | Date | null;

interface CursorBody {
  k: string | null;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function encodeCursor(k: KeyValue, id: string): string {
  const body: CursorBody = { k: k instanceof Date ? k.toISOString() : k, id };
  return Buffer.from(JSON.stringify(body)).toString("base64url");
}

function invalidCursor(): BadRequestError {
  return new BadRequestError("query.cursor is not valid", {
    code: ErrorCodes.INVALID_FIELD,
    details: {
      field: "query.cursor",
      errors: [{ field: "query.cursor", message: "query.cursor is not valid" }],
    },
  });
}

type KeyKind = "instant" | "date" | "text";

function kindOf(column: PgColumn): KeyKind {
  if (column.columnType === "PgTimestamp") return "instant";
  if (column.columnType === "PgDateString") return "date";
  return "text";
}

/** Decodes and checks a cursor against the key column's type. Bad → 400. */
export function decodeCursor(cursor: string, column: PgColumn): { k: KeyValue; id: string } {
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  const { k, id } = (body ?? {}) as Partial<CursorBody>;
  if (typeof id !== "string" || !UUID.test(id)) throw invalidCursor();
  if (k === null) {
    if (column.notNull) throw invalidCursor();
    return { k: null, id };
  }
  if (typeof k !== "string") throw invalidCursor();

  switch (kindOf(column)) {
    case "instant": {
      const d = new Date(k);
      if (Number.isNaN(d.getTime())) throw invalidCursor();
      return { k: d, id };
    }
    case "date":
      if (!DATE_ONLY.test(k)) throw invalidCursor();
      return { k, id };
    default:
      return { k, id };
  }
}

export interface Keyset {
  /** The "after the cursor" condition; undefined on the first page. */
  where: SQL | undefined;
  orderBy: SQL[];
}

/**
 * The WHERE and ORDER BY for one page, newest first. A nullable key sorts its
 * nulls last, so after a non-null cursor the null rows still follow, and after a
 * null cursor only null rows with a smaller id remain.
 */
export function keyset(key: PgColumn, id: PgColumn, cursor: string | undefined): Keyset {
  const nullable = !key.notNull;
  const orderBy = [nullable ? sql`${key} desc nulls last` : desc(key), desc(id)];
  if (cursor === undefined) return { where: undefined, orderBy };

  const c = decodeCursor(cursor, key);
  if (c.k === null) return { where: and(isNull(key), lt(id, c.id)), orderBy };

  const after = or(lt(key, c.k), and(eq(key, c.k), lt(id, c.id)));
  return { where: nullable ? or(after, isNull(key)) : after, orderBy };
}

/**
 * Trims a `limit + 1` fetch to `limit` rows and derives the next cursor: there is a
 * next page only when the extra row came back.
 */
export function page<T>(
  rows: T[],
  limit: number,
  cursorOf: (row: T) => [KeyValue, string],
): { rows: T[]; next_cursor: string | null } {
  if (rows.length <= limit) return { rows, next_cursor: null };
  const pageRows = rows.slice(0, limit);
  const [k, id] = cursorOf(pageRows[pageRows.length - 1]!);
  return { rows: pageRows, next_cursor: encodeCursor(k, id) };
}
