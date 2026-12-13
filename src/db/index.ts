import { readFileSync } from "fs";
import { Pool, type PoolConfig } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

/**
 * TLS for the database connection.
 *
 * - `DATABASE_SSL=false`: no TLS. For a plain local Postgres (docker compose,
 *   Testcontainers), which would otherwise fail with "server does not support SSL".
 * - Otherwise TLS is required **and the server certificate is verified** against the
 *   CA bundle at `DATABASE_SSL_CA` (for RDS, the AWS global bundle:
 *   https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem; the image
 *   ships it). v2 used `rejectUnauthorized: false`, which encrypted the connection
 *   but accepted any certificate. v3 fails closed: with TLS on and no CA bundle,
 *   startup throws rather than connecting unverified.
 */
export function sslConfig(env: NodeJS.ProcessEnv = process.env): PoolConfig["ssl"] {
  if (env.DATABASE_SSL === "false") return false;
  const caPath = env.DATABASE_SSL_CA;
  if (!caPath) {
    throw new Error(
      "DATABASE_SSL_CA is not set. Refusing to connect to the database over unverified TLS — " +
        "point DATABASE_SSL_CA at the RDS CA bundle, or set DATABASE_SSL=false for a local Postgres.",
    );
  }
  return { ca: readFileSync(caPath, "utf8"), rejectUnauthorized: true };
}

export function createDb(connectionString = process.env.DATABASE_URL) {
  // Without a URL, pg silently falls back to localhost:5432 and every query fails
  // with ECONNREFUSED. Fail at startup with the actual cause instead.
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set. Refusing to start — configure DATABASE_URL.");
  }
  const pool = new Pool({ connectionString, ssl: sslConfig() });
  return { pool, db: drizzle(pool, { schema }) };
}

export type Db = ReturnType<typeof createDb>["db"];

/** Shared pool and Drizzle client for the whole app. */
export const { pool, db } = createDb();
