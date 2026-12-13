import { eq, inArray } from "drizzle-orm";
import type { Db } from "../../db/index";
import { uploads, type Upload } from "../../db/schema";

export type UploadSummary = Pick<Upload, "id" | "status" | "content_type">;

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
