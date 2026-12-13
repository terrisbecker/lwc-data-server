/**
 * Applies pending Drizzle migrations from ./drizzle (drizzle-orm's migrator, so
 * drizzle-kit is not needed at runtime). All pending migrations run in one
 * transaction: a failed assertion in drizzle/0001_v3.sql leaves the DB unchanged.
 *
 *   npm run db:migrate                     (dev, via tsx)
 *   node dist/scripts/migrate.js           (in the image)
 *
 * A database that already ran the Prisma migrations must be baselined first
 * (npm run db:baseline), or 0000_baseline.sql fails on "schema already exists".
 */
import "dotenv/config";
import path from "path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb } from "../src/db/index";
import { rootCause } from "../src/db/errors";

async function main(): Promise<void> {
  const { db, pool } = createDb();
  // Resolved from the working directory: /app in the image, the repo root in dev.
  const migrationsFolder = path.resolve(process.cwd(), "drizzle");
  try {
    await migrate(db, { migrationsFolder });
    console.log("Migrations applied.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  const cause = rootCause(err);
  // Nothing was applied: all pending migrations share one transaction.
  console.error("Migration failed, nothing applied:", cause instanceof Error ? cause.message : cause);
  process.exit(1);
});
