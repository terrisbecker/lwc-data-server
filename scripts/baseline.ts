/**
 * Marks drizzle/0000_baseline.sql as applied, without running it, on a database
 * that already has the v2 schema from the Prisma migrations (prod, an existing
 * local DB). Run once, before the first `npm run db:migrate` on such a database.
 *
 *   npm run db:baseline
 *   node dist/scripts/baseline.js          (in the image)
 *
 * Idempotent. Refuses to run unless the v2 schema is actually there (all six Prisma
 * migrations finished), so it can't hide a missing table from the migrator.
 */
import "dotenv/config";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import path from "path";
import { createDb } from "../src/db/index";

const BASELINE_TAG = "0000_baseline";
const PRISMA_MIGRATIONS = 6;

async function main(): Promise<void> {
  const folder = path.resolve(process.cwd(), "drizzle");
  const journal = JSON.parse(readFileSync(path.join(folder, "meta/_journal.json"), "utf8")) as {
    entries: { tag: string; when: number }[];
  };
  const entry = journal.entries.find((e) => e.tag === BASELINE_TAG);
  if (!entry) throw new Error(`${BASELINE_TAG} is not in drizzle/meta/_journal.json`);
  // Same hash the drizzle migrator computes: sha256 of the file contents.
  const hash = createHash("sha256")
    .update(readFileSync(path.join(folder, `${BASELINE_TAG}.sql`), "utf8"))
    .digest("hex");

  const { pool } = createDb();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const prisma = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM public._prisma_migrations
       WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
    );
    if (Number(prisma.rows[0]?.n) < PRISMA_MIGRATIONS) {
      throw new Error(
        `Expected ${PRISMA_MIGRATIONS} finished Prisma migrations, found ${prisma.rows[0]?.n}. ` +
          "Run `npx prisma migrate deploy` from the v2 release first.",
      );
    }
    // The table layout drizzle-orm's pg migrator creates.
    await client.query(`CREATE SCHEMA IF NOT EXISTS drizzle`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
         id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`,
    );
    const existing = await client.query(
      `SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at = $1`,
      [entry.when],
    );
    if (existing.rowCount) {
      console.log(`${BASELINE_TAG} is already recorded as applied.`);
    } else {
      await client.query(
        `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)`,
        [hash, entry.when],
      );
      console.log(`Recorded ${BASELINE_TAG} as applied.`);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Baseline failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
