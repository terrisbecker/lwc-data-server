/**
 * drizzle/0001_v3.sql against real Postgres: a fresh database gets the v3 shape,
 * a v2 database with v2-shaped rows is transformed correctly, and every abort
 * path leaves the v2 schema untouched (one transaction).
 */
import { describe, it, expect } from "vitest";
import type { Client } from "pg";
import { freshDatabase, runMigrations, migrationsUpTo, connect } from "./helpers/db";

const ALICE = "00000000-0000-4000-8000-00000000000a";
const BOB = "00000000-0000-4000-8000-00000000000b";
const ADMIN_ROLE = "00000000-0000-4000-8000-0000000000a1";
const VOL_ROLE = "00000000-0000-4000-8000-0000000000a2";
const GUEST_ROLE = "00000000-0000-4000-8000-0000000000a3";
const UPLOAD_1 = "00000000-0000-4000-8000-0000000000c1";
const UPLOAD_2 = "00000000-0000-4000-8000-0000000000c2";
const LOC = "00000000-0000-4000-8000-0000000000d1";

/** A database at the v2 baseline (0000 only), as prod is before switchover. */
async function v2Database(): Promise<{ url: string; client: Client }> {
  const url = await freshDatabase();
  await runMigrations(url, migrationsUpTo(1));
  return { url, client: await connect(url) };
}

async function seedV2Users(c: Client): Promise<void> {
  await c.query(
    `INSERT INTO users.roles (id, name) VALUES ($1, 'admin'), ($2, 'volunteer'), ($3, 'guest')`,
    [ADMIN_ROLE, VOL_ROLE, GUEST_ROLE],
  );
  await c.query(
    `INSERT INTO users.users (id, email, password_hash, created_at, updated_at) VALUES
       ($1, 'alice@example.org', 'x', '2026-01-01 10:00:00.123456+00', now()),
       ($2, 'bob@example.org',   'x', '2026-01-02 10:00:00+00',        now())`,
    [ALICE, BOB],
  );
  // Alice has two roles (admin must win); Bob is a volunteer.
  await c.query(
    `INSERT INTO users.user_roles (user_id, role_id) VALUES ($1, $3), ($1, $4), ($2, $4)`,
    [ALICE, BOB, ADMIN_ROLE, VOL_ROLE],
  );
}

async function expectV2Untouched(c: Client): Promise<void> {
  const cols = await c.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'pmn' AND table_name = 'pmn_combined_field_data' AND column_name = 'sample_date'`,
  );
  expect(cols.rowCount).toBe(1);
  const rbac = await c.query(`SELECT to_regclass('users.user_roles') AS t`);
  expect(rbac.rows[0].t).toBe("users.user_roles");
}

describe("v3 migration", () => {
  it("builds the v3 schema on a fresh database", async () => {
    const url = await freshDatabase();
    await runMigrations(url);
    const c = await connect(url);
    try {
      const cols = await c.query<{ table_name: string; column_name: string; udt_name: string }>(
        `SELECT table_name, column_name, udt_name FROM information_schema.columns
         WHERE table_schema IN ('pmn', 'users', 'watershed_field_data')`,
      );
      const has = (t: string, col: string) => cols.rows.find((r) => r.table_name === t && r.column_name === col);
      expect(has("pmn_combined_field_data", "barometric_pressure")).toBeTruthy();
      expect(has("pmn_combined_field_data", "barometeric_pressure")).toBeFalsy();
      expect(has("pmn_combined_field_data", "sampled_on")?.udt_name).toBe("date");
      expect(has("pmn_combined_field_data", "sampled_at")?.udt_name).toBe("timestamptz");
      expect(has("pmn_combined_field_data", "microcystis")?.udt_name).toBe("cyano_level");
      expect(has("pmn_combined_field_data", "scum_photos")?.udt_name).toBe("_uuid");
      expect(has("phosphate_data", "location_id")).toBeTruthy();
      expect(has("phosphate_data", "measured_at")?.udt_name).toBe("timestamptz");
      expect(has("locations", "name")).toBeTruthy();
      expect(has("users", "role")?.udt_name).toBe("role");
      expect(has("upload", "status")?.udt_name).toBe("upload_status");

      const rbac = await c.query(
        `SELECT to_regclass('users.roles') r, to_regclass('users.user_roles') ur,
                to_regclass('users.permissions') p, to_regclass('users.role_permissions') rp`,
      );
      expect(rbac.rows[0]).toEqual({ r: null, ur: null, p: null, rp: null });

      // DB-side defaults that Prisma used to fill in client-side.
      const u = await c.query(
        `INSERT INTO users.users (email, password_hash) VALUES ('new@example.org', 'x')
         RETURNING id, role, updated_at`,
      );
      expect(u.rows[0]).toMatchObject({ role: "volunteer" });
      expect(u.rows[0].id).toMatch(/^[0-9a-f-]{36}$/);
    } finally {
      await c.end();
    }
  });

  it("transforms v2 data", async () => {
    const { url, client: c } = await v2Database();
    try {
      await seedV2Users(c);
      await c.query(
        `INSERT INTO users.upload (id, user_id, original_name, object_key, content_type, size_bytes, status, updated_at)
         VALUES ($1, $3, 'a.jpg', 'k1', 'image/jpeg', 1, 'pending', now()),
                ($2, $3, 'b.jpg', 'k2', 'image/jpeg', 1, ' Confirmed', now())`,
        [UPLOAD_1, UPLOAD_2, BOB],
      );
      await c.query(
        `INSERT INTO pmn.pmn_combined_field_data
           (sample_date, sample_time, barometeric_pressure, ph, aphanizomenon, microcystis, woronichinia,
            planktothrix, photos, scum_photos, has_scum, general_comments)
         VALUES
           ('2026-07-01', '08:30', 1013.25, 7.40, 'Yes', ' elevated', 'NO', '', ARRAY[$1], ARRAY[$2], true, 'summer'),
           ('2026-01-15', '08:30', NULL, NULL, 'No', NULL, NULL, NULL, NULL, NULL, false, 'winter'),
           ('2026-03-03', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{}', '{}', false, 'date only'),
           (NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{}', '{}', false, 'neither')`,
        [UPLOAD_1, UPLOAD_2],
      );
      await c.query(
        `INSERT INTO watershed_field_data.locations (loc_id, loc_name, latitude, longitude) VALUES ($1, 'Creek', 45.6, -122.4)`,
        [LOC],
      );
      await c.query(
        `INSERT INTO watershed_field_data.phosphate_data
           (id, lab_case_file_number, loc_id, measurement_date, measurement_time, analysis_date,
            analyte_id, analyte_level, unit)
         VALUES (gen_random_uuid(), 42, $1, '2026-07-08', '13:05', '2026-07-10', 'PO4', 0.12, 'mg/L')`,
        [LOC],
      );

      await runMigrations(url);

      // users: highest role wins, sub-ms timestamp rounded to ms.
      const users = await c.query(`SELECT email, role, created_at FROM users.users ORDER BY email`);
      expect(users.rows.map((r) => [r.email, r.role])).toEqual([
        ["alice@example.org", "admin"],
        ["bob@example.org", "volunteer"],
      ]);
      expect((users.rows[0].created_at as Date).toISOString()).toBe("2026-01-01T10:00:00.123Z");

      const uploads = await c.query(`SELECT id, status FROM users.upload ORDER BY id`);
      expect(uploads.rows.map((r) => r.status)).toEqual(["pending", "confirmed"]);

      // pmn: Pacific local -> instant (PDT in July, PST in January); date-only
      // keeps the date and gets no invented time.
      const pmn = await c.query(
        `SELECT general_comments, sampled_on::text, sampled_at, barometric_pressure::float8 AS bp,
                aphanizomenon::text, microcystis::text, woronichinia::text, planktothrix::text,
                photos::text[], scum_photos::text[]
         FROM pmn.pmn_combined_field_data`,
      );
      const row = (name: string) => pmn.rows.find((r) => r.general_comments === name)!;
      expect(row("summer").sampled_on).toBe("2026-07-01");
      expect((row("summer").sampled_at as Date).toISOString()).toBe("2026-07-01T15:30:00.000Z");
      expect((row("winter").sampled_at as Date).toISOString()).toBe("2026-01-15T16:30:00.000Z");
      expect(row("date only")).toMatchObject({ sampled_on: "2026-03-03", sampled_at: null });
      expect(row("neither")).toMatchObject({ sampled_on: null, sampled_at: null });
      expect(row("summer")).toMatchObject({
        bp: 1013.25,
        aphanizomenon: "yes",
        microcystis: "elevated",
        woronichinia: "no",
        planktothrix: null, // blank -> null
        photos: [UPLOAD_1],
        scum_photos: [UPLOAD_2],
      });
      expect(row("winter")).toMatchObject({ aphanizomenon: "no", photos: [], scum_photos: [] });

      const phos = await c.query(
        `SELECT p.location_id, p.measured_at, p.analysis_date::text, l.name
         FROM watershed_field_data.phosphate_data p
         JOIN watershed_field_data.locations l ON l.id = p.location_id`,
      );
      expect(phos.rows[0]).toMatchObject({ location_id: LOC, analysis_date: "2026-07-10", name: "Creek" });
      expect((phos.rows[0].measured_at as Date).toISOString()).toBe("2026-07-08T20:05:00.000Z");
    } finally {
      await c.end();
    }
  });

  describe("aborts and leaves v2 untouched", () => {
    it("on an unmapped cyanobacteria value, listing it", async () => {
      const { url, client: c } = await v2Database();
      try {
        await seedV2Users(c);
        await c.query(
          `INSERT INTO pmn.pmn_combined_field_data (sample_date, woronichinia, microcystis)
           VALUES ('2026-07-01', 'N', 'Yes'), ('2026-07-02', 'maybe', NULL)`,
        );
        await expect(runMigrations(url)).rejects.toThrow(/woronichinia='N'.*woronichinia='maybe'|woronichinia='maybe'.*woronichinia='N'/);
        await expectV2Untouched(c);
      } finally {
        await c.end();
      }
    });

    it("on a user with no admin/volunteer role", async () => {
      const { url, client: c } = await v2Database();
      try {
        await seedV2Users(c);
        await c.query(
          `INSERT INTO users.users (id, email, password_hash, updated_at)
           VALUES (gen_random_uuid(), 'guest@example.org', 'x', now())`,
        );
        await expect(runMigrations(url)).rejects.toThrow(/no admin\/volunteer role.*guest@example\.org/);
        await expectV2Untouched(c);
      } finally {
        await c.end();
      }
    });

    it("on a pmn time without a date", async () => {
      const { url, client: c } = await v2Database();
      try {
        await seedV2Users(c);
        await c.query(`INSERT INTO pmn.pmn_combined_field_data (sample_time) VALUES ('08:30')`);
        await expect(runMigrations(url)).rejects.toThrow(/sample_time but no sample_date/);
        await expectV2Untouched(c);
      } finally {
        await c.end();
      }
    });

    it("on a photo id that is not a UUID", async () => {
      const { url, client: c } = await v2Database();
      try {
        await seedV2Users(c);
        await c.query(`INSERT INTO pmn.pmn_combined_field_data (photos) VALUES (ARRAY['not-a-uuid'])`);
        await expect(runMigrations(url)).rejects.toThrow(/uuid/i);
        await expectV2Untouched(c);
      } finally {
        await c.end();
      }
    });
  });
});
