import { eq, getTableColumns } from "drizzle-orm";
import type { Db } from "../../db/index";
import { userAccounts, type UserAccount } from "../../db/schema";
import { keyset, page } from "../../http/pagination";

export type SafeUser = Omit<UserAccount, "password_hash">;
export type NewUser = typeof userAccounts.$inferInsert;

/** Every column except password_hash, which never leaves the queries layer. */
const { password_hash: _omit, ...safeColumns } = getTableColumns(userAccounts);

/** One page, newest first: `(created_at DESC, id DESC)`. */
export async function listUserAccounts(db: Db, { limit, cursor }: { limit: number; cursor?: string }) {
  const ks = keyset(userAccounts.created_at, userAccounts.id, cursor);
  const rows = await db
    .select(safeColumns)
    .from(userAccounts)
    .where(ks.where)
    .orderBy(...ks.orderBy)
    .limit(limit + 1);
  return page(rows, limit, (r) => [r.created_at, r.id]);
}

export async function findUserById(db: Db, id: string): Promise<SafeUser | undefined> {
  const [row] = await db.select(safeColumns).from(userAccounts).where(eq(userAccounts.id, id)).limit(1);
  return row;
}

export async function insertUser(db: Db, values: NewUser): Promise<SafeUser> {
  const [row] = await db.insert(userAccounts).values(values).returning(safeColumns);
  return row!;
}

/** undefined when there is no such user. */
export async function updateUserById(db: Db, id: string, values: Partial<NewUser>): Promise<SafeUser | undefined> {
  const [row] = await db.update(userAccounts).set(values).where(eq(userAccounts.id, id)).returning(safeColumns);
  return row;
}

/** false when there is no such user. Their uploads go with them (FK cascade). */
export async function deleteUserById(db: Db, id: string): Promise<boolean> {
  const rows = await db.delete(userAccounts).where(eq(userAccounts.id, id)).returning({ id: userAccounts.id });
  return rows.length > 0;
}
