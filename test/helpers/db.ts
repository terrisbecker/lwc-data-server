import { randomUUID } from "crypto";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { Client } from "pg";
import { inject } from "vitest";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb, type Db } from "../../src/db/index";
import { rootCause } from "../../src/db/errors";

export const MIGRATIONS = path.resolve(__dirname, "../../drizzle");

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/** A new, empty database on the shared test container. Returns its URL. */
export async function freshDatabase(): Promise<string> {
  const admin = inject("pgAdminUrl");
  const name = `t_${randomUUID().replace(/-/g, "")}`;
  const client = new Client({ connectionString: admin });
  await client.connect();
  try {
    await client.query(`CREATE DATABASE ${name}`);
  } finally {
    await client.end();
  }
  return withDatabase(admin, name);
}

/**
 * A migrations folder holding only the first `count` journal entries, so a test
 * can stop at the v2 baseline, insert v2-shaped rows, then run the rest.
 */
export function migrationsUpTo(count: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lwc-migrations-"));
  cpSync(MIGRATIONS, dir, { recursive: true });
  const journalPath = path.join(dir, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

/** Runs the migrations in `folder` (default: all of them) against `url`. */
export async function runMigrations(url: string, folder = MIGRATIONS): Promise<void> {
  const { db, pool } = createDb(url);
  try {
    await migrate(db, { migrationsFolder: folder });
  } catch (err) {
    throw rootCause(err);
  } finally {
    await pool.end();
  }
}

/** A connected pg client; the caller ends it. */
export async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

/** A fresh, fully migrated database with a Drizzle client; call `end()` when done. */
export async function migratedDb(): Promise<{ url: string; db: Db; end: () => Promise<void> }> {
  const url = await freshDatabase();
  await runMigrations(url);
  const { db, pool } = createDb(url);
  return { url, db, end: () => pool.end() };
}
