import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../../db/index";
import { uploads, type Upload } from "../../db/schema";
import { keyset, page } from "../../http/pagination";

export type UploadSummary = Pick<Upload, "id" | "status" | "content_type">;
export type NewUpload = typeof uploads.$inferInsert;

/** All rows in one statement, so a failure leaves none behind. */
export async function insertUploads(db: Db, rows: NewUpload[]): Promise<void> {
  await db.insert(uploads).values(rows);
}

/** Marks the caller's pending uploads among `ids` confirmed. Returns how many. */
export async function confirmUploadsForUser(db: Db, ids: string[], userId: string): Promise<number> {
  const rows = await db
    .update(uploads)
    .set({ status: "confirmed" })
    .where(and(inArray(uploads.id, ids), eq(uploads.user_id, userId), eq(uploads.status, "pending")))
    .returning({ id: uploads.id });
  return rows.length;
}

/**
 * The uploads among `ids` that exist, in any status (v2's findConfirmedUploadsByIds,
 * generalised). Callers filter: record `photos` need only exist; scum photos must be
 * confirmed images.
 */
export async function findUploadsByIds(db: Db, ids: string[]): Promise<UploadSummary[]> {
  if (ids.length === 0) return [];
  return db
    .select({ id: uploads.id, status: uploads.status, content_type: uploads.content_type })
    .from(uploads)
    .where(inArray(uploads.id, ids));
}

export async function findUploadById(db: Db, id: string): Promise<Upload | undefined> {
  const [row] = await db.select().from(uploads).where(eq(uploads.id, id)).limit(1);
  return row;
}

/** One page of the caller's confirmed uploads, newest first: `(created_at DESC, id DESC)`. */
export async function listConfirmedUploads(
  db: Db,
  userId: string,
  { limit, cursor }: { limit: number; cursor?: string },
) {
  const ks = keyset(uploads.created_at, uploads.id, cursor);
  const rows = await db
    .select()
    .from(uploads)
    .where(and(eq(uploads.user_id, userId), eq(uploads.status, "confirmed"), ks.where))
    .orderBy(...ks.orderBy)
    .limit(limit + 1);
  return page(rows, limit, (r) => [r.created_at, r.id]);
}
