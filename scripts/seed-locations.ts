/**
 * Seeds watershed_field_data.locations from scripts/seed-data/locations.ts.
 * Idempotent: `name` has no unique constraint, so a location whose name already
 * exists is skipped.
 *
 *   npm run seed:locations                 (dev, via tsx)
 *   node dist/scripts/seed-locations.js    (in the image)
 */
import "dotenv/config";
import { createDb } from "../src/db/index";
import { locations as locationsTable } from "../src/db/schema";
import { locations } from "./seed-data/locations";

async function main(): Promise<void> {
  const { db, pool } = createDb();
  try {
    console.log(`Seeding watershed_field_data.locations (${locations.length} provided)...`);
    const existing = new Set((await db.select({ name: locationsTable.name }).from(locationsTable)).map((l) => l.name));
    const fresh = locations.filter((l) => !existing.has(l.name));
    if (fresh.length > 0) {
      await db.insert(locationsTable).values(
        fresh.map((l) => ({ name: l.name, latitude: l.latitude, longitude: l.longitude, description: l.description ?? null })),
      );
    }
    console.log(
      `Locations seed complete. Inserted ${fresh.length}, skipped ${locations.length - fresh.length} (already present).`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
