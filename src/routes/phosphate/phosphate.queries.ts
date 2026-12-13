import { eq, getTableColumns } from "drizzle-orm";
import type { Db } from "../../db/index";
import { locations, phosphateRecords, type Location, type NewPhosphateRecord, type PhosphateRecord } from "../../db/schema";
import { keyset, page } from "../../http/pagination";

export type PhosphateWithLocation = PhosphateRecord & { location: Location };

/** Every record column, plus its location as a nested object. */
const withLocation = () => ({ ...getTableColumns(phosphateRecords), location: getTableColumns(locations) });

/** One page, newest first: `(measured_at DESC, id DESC)`. */
export async function listPhosphateRecords(db: Db, { limit, cursor }: { limit: number; cursor?: string }) {
  const ks = keyset(phosphateRecords.measured_at, phosphateRecords.id, cursor);
  const rows = await db
    .select(withLocation())
    .from(phosphateRecords)
    .innerJoin(locations, eq(phosphateRecords.location_id, locations.id))
    .where(ks.where)
    .orderBy(...ks.orderBy)
    .limit(limit + 1);
  return page(rows, limit, (r) => [r.measured_at, r.id]);
}

export async function findPhosphateRecordById(db: Db, id: string): Promise<PhosphateWithLocation | undefined> {
  const [row] = await db
    .select(withLocation())
    .from(phosphateRecords)
    .innerJoin(locations, eq(phosphateRecords.location_id, locations.id))
    .where(eq(phosphateRecords.id, id))
    .limit(1);
  return row;
}

export async function findLocationById(db: Db, id: string): Promise<{ id: string } | undefined> {
  const [row] = await db.select({ id: locations.id }).from(locations).where(eq(locations.id, id)).limit(1);
  return row;
}

export async function insertPhosphateRecord(db: Db, values: NewPhosphateRecord): Promise<string> {
  const [row] = await db.insert(phosphateRecords).values(values).returning({ id: phosphateRecords.id });
  return row!.id;
}

/** false when there is no such record. */
export async function updatePhosphateRecordById(
  db: Db,
  id: string,
  values: Partial<NewPhosphateRecord>,
): Promise<boolean> {
  const rows = await db
    .update(phosphateRecords)
    .set(values)
    .where(eq(phosphateRecords.id, id))
    .returning({ id: phosphateRecords.id });
  return rows.length > 0;
}

/** false when there is no such record. */
export async function deletePhosphateRecordById(db: Db, id: string): Promise<boolean> {
  const rows = await db
    .delete(phosphateRecords)
    .where(eq(phosphateRecords.id, id))
    .returning({ id: phosphateRecords.id });
  return rows.length > 0;
}
