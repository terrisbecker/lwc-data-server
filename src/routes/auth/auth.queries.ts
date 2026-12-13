import { eq } from "drizzle-orm";
import type { Db } from "../../db/index";
import { userAccounts, type UserAccount } from "../../db/schema";

export async function findUserByEmail(db: Db, email: string): Promise<UserAccount | undefined> {
  const [user] = await db.select().from(userAccounts).where(eq(userAccounts.email, email)).limit(1);
  return user;
}
