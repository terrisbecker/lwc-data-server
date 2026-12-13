/**
 * Keyset pagination (src/http/pagination.ts) against real Postgres: walking every
 * page returns exactly the rows of one full ORDER BY, in the same order, for a
 * nullable date key (PMN sampled_on, nulls last) and a timestamptz key with ties
 * (uploads created_at).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { createDb, type Db } from "../src/db/index";
import { pmnRecords, uploads, userAccounts } from "../src/db/schema";
import { BadRequestError } from "../src/http/api.error";
import { decodeCursor, encodeCursor, keyset, page, type KeyValue } from "../src/http/pagination";
import { freshDatabase, runMigrations } from "./helpers/db";

let db: Db;
let end: () => Promise<void>;

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

beforeAll(async () => {
  const url = await freshDatabase();
  await runMigrations(url);
  const conn = createDb(url);
  db = conn.db;
  end = () => conn.pool.end();

  // 23 PMN rows: duplicate dates, a run of undated rows, ids not in date order.
  const dates = ["2026-07-01", "2026-07-03", "2026-07-03", "2026-07-03", "2026-06-30", null];
  await db.insert(pmnRecords).values(
    Array.from({ length: 23 }, (_, i) => ({ id: id(1000 + ((i * 7) % 23)), sampled_on: dates[i % dates.length] })),
  );

  // 17 uploads for one user, created_at with ties down to the millisecond.
  await db.insert(userAccounts).values({ id: id(1), email: "u@example.org", password_hash: "x" });
  const base = Date.parse("2026-07-01T12:00:00.123Z");
  await db.insert(uploads).values(
    Array.from({ length: 17 }, (_, i) => ({
      id: id(2000 + ((i * 5) % 17)),
      user_id: id(1),
      original_name: "a.jpg",
      object_key: `k${i}`,
      content_type: "image/jpeg",
      size_bytes: 1,
      created_at: new Date(base + (i % 4) * 1000),
    })),
  );
});

afterAll(async () => end?.());

/** Walks every page with `limit`, the way a client follows meta.next_cursor. */
async function walk<T extends { id: string }>(
  table: PgTable,
  key: PgColumn,
  idCol: PgColumn,
  keyOf: (row: T) => KeyValue,
  limit: number,
  filter?: SQL,
): Promise<{ ids: string[]; pages: number }> {
  const ids: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const ks = keyset(key, idCol, cursor);
    const rows = (await db
      .select()
      .from(table)
      .where(and(filter, ks.where))
      .orderBy(...ks.orderBy)
      .limit(limit + 1)) as T[];
    const p = page(rows, limit, (r) => [keyOf(r), r.id]);
    ids.push(...p.rows.map((r) => r.id));
    pages++;
    expect(p.rows.length).toBeLessThanOrEqual(limit);
    cursor = p.next_cursor ?? undefined;
  } while (cursor !== undefined);
  return { ids, pages };
}

describe("keyset pagination", () => {
  it.each([1, 4, 5, 23, 100])("PMN, nullable date key, limit %i", async (limit) => {
    const all = await db
      .select({ id: pmnRecords.id })
      .from(pmnRecords)
      .orderBy(...keyset(pmnRecords.sampled_on, pmnRecords.id, undefined).orderBy);
    const { ids, pages } = await walk<typeof pmnRecords.$inferSelect>(
      pmnRecords,
      pmnRecords.sampled_on,
      pmnRecords.id,
      (r) => r.sampled_on,
      limit,
    );
    expect(ids).toEqual(all.map((r) => r.id));
    expect(pages).toBe(Math.max(1, Math.ceil(23 / limit)));
  });

  it("PMN order is newest first, undated last", async () => {
    const rows = await db
      .select({ d: pmnRecords.sampled_on })
      .from(pmnRecords)
      .orderBy(...keyset(pmnRecords.sampled_on, pmnRecords.id, undefined).orderBy);
    expect(rows[0]!.d).toBe("2026-07-03");
    expect(rows[rows.length - 1]!.d).toBeNull();
  });

  it.each([1, 3, 4, 16, 17])("uploads, timestamptz key with ties, limit %i", async (limit) => {
    const filter = eq(uploads.user_id, id(1));
    const all = await db
      .select({ id: uploads.id })
      .from(uploads)
      .where(filter)
      .orderBy(...keyset(uploads.created_at, uploads.id, undefined).orderBy);
    const { ids } = await walk<typeof uploads.$inferSelect>(
      uploads,
      uploads.created_at,
      uploads.id,
      (r) => r.created_at,
      limit,
      filter,
    );
    expect(ids).toEqual(all.map((r) => r.id));
    expect(new Set(ids).size).toBe(17);
  });
});

describe("cursor decoding", () => {
  const raw = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

  it("round-trips each key type", () => {
    const at = new Date("2026-07-01T12:00:00.123Z");
    expect(decodeCursor(encodeCursor(at, id(1)), uploads.created_at)).toEqual({ k: at, id: id(1) });
    expect(decodeCursor(encodeCursor("2026-07-01", id(1)), pmnRecords.sampled_on)).toEqual({ k: "2026-07-01", id: id(1) });
    expect(decodeCursor(encodeCursor(null, id(1)), pmnRecords.sampled_on)).toEqual({ k: null, id: id(1) });
  });

  it.each([
    ["not base64 JSON", "%%%"],
    ["JSON but not an object", raw(42)],
    ["missing id", raw({ k: "2026-07-01" })],
    ["non-UUID id", raw({ k: "2026-07-01", id: "1" })],
    ["numeric key", raw({ k: 5, id: id(1) })],
    ["bad date", raw({ k: "July 1", id: id(1) })],
  ])("rejects %s with 400 INVALID_FIELD", (_name, cursor) => {
    try {
      decodeCursor(cursor, pmnRecords.sampled_on);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestError);
      expect(err).toMatchObject({ status: 400, code: "INVALID_FIELD", details: { field: "query.cursor" } });
    }
  });

  it("rejects a null key for a NOT NULL column, and an unparseable instant", () => {
    expect(() => decodeCursor(raw({ k: null, id: id(1) }), uploads.created_at)).toThrow(BadRequestError);
    expect(() => decodeCursor(raw({ k: "not a date", id: id(1) }), uploads.created_at)).toThrow(BadRequestError);
  });
});
