/**
 * Drizzle schema: the v3 shape of the database (CHANGELOG-v3.md §4).
 *
 * Property names are the column names, so a selected row is already in the API's
 * snake_case shape. The data migration that gets an existing v2 database here is
 * hand-written: drizzle/0001_v3.sql. drizzle/0000_baseline.sql is the v2 schema.
 *
 * Conventions:
 * - `numeric` columns use `mode: "number"`: the API emits decimals as JSON numbers.
 * - `date` columns use `mode: "string"`: the API emits date-only values as "YYYY-MM-DD".
 * - `timestamptz` columns are precision 3 (milliseconds) in `mode: "date"`, so a value
 *   round-trips through a JS Date exactly. Keyset cursors depend on that.
 * - `updated_at` is set with the database's `now()`, like `created_at`'s default, so
 *   both come from one clock (the app's clock can drift from the database's).
 */
import { sql } from "drizzle-orm";
import {
  pgSchema,
  uuid,
  varchar,
  date,
  time,
  numeric,
  text,
  boolean,
  timestamp,
  doublePrecision,
  integer,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const camas = pgSchema("camas");
export const pmn = pgSchema("pmn");
export const users = pgSchema("users");
export const watershed = pgSchema("watershed_field_data");

// ---------- enums ----------

export const ROLES = ["volunteer", "admin"] as const;
export type Role = (typeof ROLES)[number];
export const roleEnum = users.enum("role", ROLES);

export const UPLOAD_STATUSES = ["pending", "confirmed"] as const;
export type UploadStatus = (typeof UPLOAD_STATUSES)[number];
export const uploadStatusEnum = users.enum("upload_status", UPLOAD_STATUSES);

export const CYANO_LEVELS = ["no", "yes", "elevated"] as const;
export type CyanoLevel = (typeof CYANO_LEVELS)[number];
export const cyanoLevelEnum = pmn.enum("cyano_level", CYANO_LEVELS);

const tstz = (name: string) => timestamp(name, { precision: 3, withTimezone: true, mode: "date" });
const decimal = (name: string) => numeric(name, { mode: "number" });
const uuidArray = (name: string) =>
  uuid(name)
    .array()
    .notNull()
    .default(sql`'{}'::uuid[]`);

// ---------- pmn ----------

export const pmnRecords = pmn.table(
  "pmn_combined_field_data",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Pacific local date; set whenever the date is known.
    sampled_on: date("sampled_on", { mode: "string" }),
    // Set only when both the date and the time were recorded.
    sampled_at: tstz("sampled_at"),
    sampling_site: text("sampling_site"),
    air_temperature: decimal("air_temperature"),
    weather: text("weather"),
    wind_direction: text("wind_direction"),
    wind_speed: text("wind_speed"),
    barometric_pressure: decimal("barometric_pressure"),
    water_temperature: decimal("water_temperature"),
    ph: decimal("ph"),
    dissolved_oxygen: decimal("dissolved_oxygen"),
    conductivity: decimal("conductivity"),
    total_dissolved_solids: decimal("total_dissolved_solids"),
    salt_ppt: decimal("salt_ppt"),
    aphanizomenon: cyanoLevelEnum("aphanizomenon"),
    dolichospermum: cyanoLevelEnum("dolichospermum"),
    microcystis: cyanoLevelEnum("microcystis"),
    planktothrix: cyanoLevelEnum("planktothrix"),
    raphidiopsis: cyanoLevelEnum("raphidiopsis"),
    woronichinia: cyanoLevelEnum("woronichinia"),
    secchi: decimal("secchi"),
    general_comments: text("general_comments"),
    photos: uuidArray("photos"),
    has_scum: boolean("has_scum").notNull().default(false),
    scum_photos: uuidArray("scum_photos"),
  },
  (t) => [
    // Keyset order for GET /v1/pmn-records: newest first, undated last.
    index("pmn_records_list_idx").on(t.sampled_on.desc().nullsLast(), t.id.desc()),
  ],
);

// ---------- camas (no endpoint yet; unchanged from v2) ----------

export const camasCityData = camas.table("camas_city_data", {
  id: uuid("id").primaryKey(),
  location: varchar("location", { length: 255 }),
  date: date("date", { mode: "string" }),
  time: time("time", { precision: 6 }),
  depth: numeric("depth"),
  temp_c: numeric("temp_c"),
  do_percent: numeric("do_percent"),
  do_mg_l: numeric("do_mg_l"),
  spc_us_cm: numeric("spc_us_cm"),
  c_us_cm: numeric("c_us_cm"),
  tds_mg_l: numeric("tds_mg_l"),
  ph: numeric("ph"),
  chl_a_rfu: numeric("chl_a_rfu"),
  phyc_rfu: numeric("phyc_rfu"),
  turbidity: numeric("turbidity"),
});

// ---------- watershed_field_data ----------

export const locations = watershed.table("locations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  description: text("description"),
});

export const phosphateRecords = watershed.table(
  "phosphate_data",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    lab_case_file_number: integer("lab_case_file_number").notNull(),
    location_id: uuid("location_id")
      .notNull()
      .references(() => locations.id),
    // Measured as Pacific local date + time, stored as an instant.
    measured_at: tstz("measured_at").notNull(),
    analysis_date: date("analysis_date", { mode: "string" }).notNull(),
    analyte_id: varchar("analyte_id", { length: 50 }).notNull(),
    analyte_level: doublePrecision("analyte_level").notNull(),
    unit: varchar("unit", { length: 50 }).notNull(),
    notes: text("notes"),
    photos: uuidArray("photos"),
  },
  (t) => [index("phosphate_records_list_idx").on(t.measured_at.desc(), t.id.desc())],
);

// ---------- users ----------

export const userAccounts = users.table(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    password_hash: text("password_hash").notNull(),
    name: text("name"),
    is_active: boolean("is_active").notNull().default(true),
    role: roleEnum("role").notNull().default("volunteer"),
    created_at: tstz("created_at").notNull().defaultNow(),
    updated_at: tstz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    uniqueIndex("users_email_key").on(t.email),
    index("users_list_idx").on(t.created_at.desc(), t.id.desc()),
  ],
);

export const uploads = users.table(
  "upload",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    user_id: uuid("user_id")
      .notNull()
      .references(() => userAccounts.id, { onDelete: "cascade", onUpdate: "cascade" }),
    original_name: text("original_name").notNull(),
    object_key: text("object_key").notNull(),
    content_type: text("content_type").notNull(),
    size_bytes: integer("size_bytes").notNull(),
    status: uploadStatusEnum("status").notNull().default("pending"),
    created_at: tstz("created_at").notNull().defaultNow(),
    updated_at: tstz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    uniqueIndex("upload_object_key_key").on(t.object_key),
    // Keyset order for GET /v1/uploads, which is scoped to the caller.
    index("upload_list_idx").on(t.user_id, t.created_at.desc(), t.id.desc()),
  ],
);

export type PmnRecord = typeof pmnRecords.$inferSelect;
export type NewPmnRecord = typeof pmnRecords.$inferInsert;
export type Location = typeof locations.$inferSelect;
export type PhosphateRecord = typeof phosphateRecords.$inferSelect;
export type NewPhosphateRecord = typeof phosphateRecords.$inferInsert;
export type UserAccount = typeof userAccounts.$inferSelect;
export type Upload = typeof uploads.$inferSelect;
