/**
 * Seeds the admin user and, into an empty table, the PMN records from
 * scripts/seed-data/pmn-records.csv when that file exists. Idempotent.
 *
 *   npm run seed                     (dev, via tsx)
 *   node dist/scripts/seed.js        (in the image: admin user only, the CSV isn't shipped)
 *
 * Needs ADMIN_SEED_EMAIL and ADMIN_SEED_PASSWORD. An existing account with that
 * email keeps its password but is (re)set to role admin, so re-running the seed
 * restores admin access if the last admin was demoted.
 */
import "dotenv/config";
import { existsSync, readFileSync } from "fs";
import path from "path";
import { count, sql } from "drizzle-orm";
import { createDb } from "../src/db/index";
import type { PgInsertValue } from "drizzle-orm/pg-core";
import { CYANO_LEVELS, pmnRecords, userAccounts, type CyanoLevel } from "../src/db/schema";
import { hashPassword } from "../src/routes/auth/password";
import { parseCSV } from "./seed-data/csv";

// Next to this file in dev (scripts/). Not copied to dist/, so absent in the image.
const CSV_PATH = path.join(__dirname, "seed-data", "pmn-records.csv");

const text = (v: string | undefined) => (v?.trim() ? v.trim() : null);

function decimal(v: string | undefined, field: string, row: number): number | null {
  const s = text(v);
  if (s === null) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`row ${row}: ${field} is not a number: ${JSON.stringify(s)}`);
  return n;
}

/** "Yes" / "NO" / "elevated" → the enum; anything else stops the seed (the migration is strict too). */
function cyano(v: string | undefined, field: string, row: number): CyanoLevel | null {
  const s = text(v)?.toLowerCase();
  if (s === undefined || s === null) return null;
  if ((CYANO_LEVELS as readonly string[]).includes(s)) return s as CyanoLevel;
  throw new Error(`row ${row}: ${field} is not one of ${CYANO_LEVELS.join("/")}: ${JSON.stringify(v)}`);
}

/** YYYY-M-D → YYYY-MM-DD, rejecting impossible dates such as 2026-02-30. */
function dateOnly(v: string | undefined, row: number): string | null {
  const s = text(v);
  if (s === null) return null;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  const d = m && new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  if (!m || !d || d.getUTCMonth() !== +m[2]! - 1 || d.getUTCDate() !== +m[3]!) {
    throw new Error(`row ${row}: sample_date is not a date: ${JSON.stringify(s)}`);
  }
  return d.toISOString().slice(0, 10);
}

/** H:MM[:SS] → HH:MM:SS. The CSV isn't zero-padded. */
function clockTime(v: string | undefined, row: number): string | null {
  const s = text(v);
  if (s === null) return null;
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (!m || +m[1]! > 23 || +m[2]! > 59 || +(m[3] ?? 0) > 59) {
    throw new Error(`row ${row}: sample_time is not a time: ${JSON.stringify(s)}`);
  }
  return `${m[1]!.padStart(2, "0")}:${m[2]}:${m[3] ?? "00"}`;
}

/** One CSV row (v2 column names) → a v3 record. Dates follow drizzle/0001_v3.sql exactly. */
function toRecord(r: Record<string, string>, row: number): PgInsertValue<typeof pmnRecords> {
  const sampledOn = dateOnly(r.sample_date, row);
  const time = clockTime(r.sample_time, row);
  return {
    sampled_on: sampledOn,
    // Pacific local date + time → instant, only when both parts were recorded.
    sampled_at:
      sampledOn && time
        ? sql`(${sampledOn}::date + ${time}::time) AT TIME ZONE 'America/Los_Angeles'`
        : null,
    sampling_site: text(r.sampling_site),
    air_temperature: decimal(r.air_temperature, "air_temperature", row),
    weather: text(r.weather),
    wind_direction: text(r.wind_direction),
    wind_speed: text(r.wind_speed),
    barometric_pressure: decimal(r.barometeric_pressure, "barometeric_pressure", row),
    water_temperature: decimal(r.water_temperature, "water_temperature", row),
    ph: decimal(r.ph, "ph", row),
    dissolved_oxygen: decimal(r.dissolved_oxygen, "dissolved_oxygen", row),
    conductivity: decimal(r.conductivity, "conductivity", row),
    total_dissolved_solids: decimal(r.total_dissolved_solids, "total_dissolved_solids", row),
    salt_ppt: decimal(r.salt_ppt, "salt_ppt", row),
    aphanizomenon: cyano(r.aphanizomenon, "aphanizomenon", row),
    dolichospermum: cyano(r.dolichospermum, "dolichospermum", row),
    microcystis: cyano(r.microcystis, "microcystis", row),
    planktothrix: cyano(r.planktothrix, "planktothrix", row),
    raphidiopsis: cyano(r.raphidiopsis, "raphidiopsis", row),
    woronichinia: cyano(r.woronichinia, "woronichinia", row),
    secchi: decimal(r.secchi, "secchi", row),
    general_comments: text(r.general_comments),
  };
}

async function main(): Promise<void> {
  const email = process.env.ADMIN_SEED_EMAIL;
  const password = process.env.ADMIN_SEED_PASSWORD;
  if (!email || !password) {
    throw new Error("ADMIN_SEED_EMAIL and ADMIN_SEED_PASSWORD must be set to seed the admin user.");
  }

  const { db, pool } = createDb();
  try {
    console.log("Seeding admin user...");
    await db
      .insert(userAccounts)
      .values({ email, password_hash: await hashPassword(password), name: "Admin", role: "admin" })
      .onConflictDoUpdate({ target: userAccounts.email, set: { role: "admin" } });

    const [{ n }] = (await db.select({ n: count() }).from(pmnRecords)) as [{ n: number }];
    if (n > 0) {
      console.log(`Skipping the PMN CSV: ${n} records already exist.`);
    } else if (!existsSync(CSV_PATH)) {
      console.log(`Skipping the PMN CSV: ${CSV_PATH} not found.`);
    } else {
      console.log("Seeding PMN records from CSV...");
      // Header is line 1, so data row i is line i + 2 (for error messages).
      const records = parseCSV(readFileSync(CSV_PATH, "utf8")).map((r, i) => toRecord(r, i + 2));
      await db.transaction(async (tx) => {
        for (let i = 0; i < records.length; i += 500) {
          await tx.insert(pmnRecords).values(records.slice(i, i + 500));
        }
      });
      console.log(`Inserted ${records.length} PMN records.`);
    }
    console.log(`Seed complete. Admin user: ${email}`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
