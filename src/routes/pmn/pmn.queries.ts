import { and, arrayContains, eq } from "drizzle-orm";
import type { Db } from "../../db/index";
import { pmnRecords, type NewPmnRecord, type PmnRecord } from "../../db/schema";
import { keyset, page } from "../../http/pagination";

export interface ListPmnOptions {
  limit: number;
  cursor?: string;
  hasScum?: boolean;
}

/** One page, newest first: `(sampled_on DESC NULLS LAST, id DESC)`. */
export async function listPmnRecords(db: Db, { limit, cursor, hasScum }: ListPmnOptions) {
  const ks = keyset(pmnRecords.sampled_on, pmnRecords.id, cursor);
  const rows = await db
    .select()
    .from(pmnRecords)
    .where(and(hasScum === undefined ? undefined : eq(pmnRecords.has_scum, hasScum), ks.where))
    .orderBy(...ks.orderBy)
    .limit(limit + 1);
  return page(rows, limit, (r) => [r.sampled_on, r.id]);
}

export async function findPmnRecordById(db: Db, id: string): Promise<PmnRecord | undefined> {
  const [row] = await db.select().from(pmnRecords).where(eq(pmnRecords.id, id)).limit(1);
  return row;
}

/** True if any record lists this upload as a scum photo: the gate for public access. */
export async function isReferencedAsScumPhoto(db: Db, uploadId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: pmnRecords.id })
    .from(pmnRecords)
    .where(arrayContains(pmnRecords.scum_photos, [uploadId]))
    .limit(1);
  return row !== undefined;
}

export async function insertPmnRecord(db: Db, values: NewPmnRecord): Promise<PmnRecord> {
  const [row] = await db.insert(pmnRecords).values(values).returning();
  return row!;
}

/** undefined when there is no such record. */
export async function updatePmnRecordById(
  db: Db,
  id: string,
  values: Partial<NewPmnRecord>,
): Promise<PmnRecord | undefined> {
  const [row] = await db.update(pmnRecords).set(values).where(eq(pmnRecords.id, id)).returning();
  return row;
}

/** false when there is no such record. */
export async function deletePmnRecordById(db: Db, id: string): Promise<boolean> {
  const rows = await db.delete(pmnRecords).where(eq(pmnRecords.id, id)).returning({ id: pmnRecords.id });
  return rows.length > 0;
}
