/**
 * /v1/phosphate-records against a migrated database (CHANGELOG-v3.md §4
 * "Phosphate records").
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { createApp } from "../src/app";
import { createDb, type Db } from "../src/db/index";
import { locations, phosphateRecords, uploads, userAccounts } from "../src/db/schema";
import { bearer, mintToken } from "./helpers/auth";
import { migratedDb } from "./helpers/db";
import { stubStorage } from "./helpers/storage";

const OWNER = "00000000-0000-4000-8000-0000000000b1";
const PHOTO = "00000000-0000-4000-8000-00000000c001";
const UNKNOWN_UPLOAD = "00000000-0000-4000-8000-00000000cfff";
const NORTH = "00000000-0000-4000-8000-00000000e001";
const SOUTH = "00000000-0000-4000-8000-00000000e002";
const UNKNOWN_LOCATION = "00000000-0000-4000-8000-00000000efff";
const MISSING_RECORD = "00000000-0000-4000-8000-00000000dfff";

const NORTH_LOCATION = { id: NORTH, name: "North inlet", latitude: 45.6, longitude: -122.4, description: "Culvert" };
const SOUTH_LOCATION = { id: SOUTH, name: "South outlet", latitude: 45.5, longitude: -122.5, description: null };

let db: Db;
let end: () => Promise<void>;
let app: ReturnType<typeof createApp>;

const storage = stubStorage();
const volunteer = bearer(mintToken("volunteer"));
const admin = bearer(mintToken("admin"));

beforeAll(async () => {
  ({ db, end } = await migratedDb());
  await db.insert(userAccounts).values({ id: OWNER, email: "owner@example.org", password_hash: "x" });
  await db.insert(uploads).values({
    id: PHOTO,
    user_id: OWNER,
    original_name: "p.jpg",
    object_key: `uploads/${OWNER}/${PHOTO}.jpg`,
    content_type: "image/jpeg",
    size_bytes: 10,
    status: "pending",
  });
  await db.insert(locations).values([NORTH_LOCATION, SOUTH_LOCATION]);
});
afterAll(async () => end?.());

beforeEach(() => {
  app = createApp({ db, storage, apiRateLimit: { windowMs: 60_000, max: 10_000 } });
});

let consoleError: MockInstance;
beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

type Json = Record<string, any>;

async function call(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await app.request(path, {
    method,
    headers: { ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}), ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, text, body: (text ? JSON.parse(text) : undefined) as Json };
}

const VALID = {
  lab_case_file_number: 4021,
  location_id: NORTH,
  measured_at: "2026-07-14T10:20:00-07:00",
  analysis_date: "2026-07-20",
  analyte_id: "TOTAL-P",
  analyte_level: 0.042,
  unit: "mg/L",
};

const create = (body: unknown, headers: Record<string, string> = volunteer) =>
  call("POST", "/v1/phosphate-records", { body, headers });
const patch = (id: string, body: unknown, headers: Record<string, string> = admin) =>
  call("PATCH", `/v1/phosphate-records/${id}`, { body, headers });

async function newRecord(overrides: Json = {}): Promise<Json> {
  const res = await create({ ...VALID, ...overrides });
  expect(res.status).toBe(201);
  return res.body.data;
}

describe("GET /v1/phosphate-records", () => {
  beforeEach(async () => {
    await db.delete(phosphateRecords);
  });

  it("is public and empty at first", async () => {
    const res = await call("GET", "/v1/phosphate-records");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [], message: "Retrieved phosphate data.", meta: { count: 0, next_cursor: null } });
  });

  it("pages newest first by measured_at, with the location joined in", async () => {
    const times = [
      "2026-07-01T17:00:00Z",
      "2026-08-15T17:00:00Z",
      "2026-07-01T17:00:00Z",
      "2025-06-30T17:00:00Z",
      "2026-07-01T17:00:00.001Z",
    ];
    for (const [i, measured_at] of times.entries()) {
      await newRecord({ measured_at, location_id: i % 2 ? SOUTH : NORTH });
    }

    const seen: Json[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = cursor ? `?limit=2&cursor=${cursor}` : "?limit=2";
      const res = await call("GET", `/v1/phosphate-records${q}`);
      expect(res.status).toBe(200);
      seen.push(...res.body.data);
      cursor = res.body.meta.next_cursor;
      pages++;
    } while (cursor);

    expect(pages).toBe(3);
    expect(seen.map((r) => r.measured_at)).toEqual([
      "2026-08-15T17:00:00.000Z",
      "2026-07-01T17:00:00.001Z",
      "2026-07-01T17:00:00.000Z",
      "2026-07-01T17:00:00.000Z",
      "2025-06-30T17:00:00.000Z",
    ]);
    expect(seen[2]!.id > seen[3]!.id).toBe(true);
    expect(new Set(seen.map((r) => r.id)).size).toBe(5);
    const south = seen.find((r) => r.location_id === SOUTH)!;
    expect(south.location).toEqual(SOUTH_LOCATION);
  });

  it.each([["limit=0"], ["cursor=bad"]])("?%s → 400 INVALID_FIELD", async (q) => {
    const res = await call("GET", `/v1/phosphate-records?${q}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_FIELD");
  });

  it("an expired token is 401 TOKEN_EXPIRED, never a guest", async () => {
    const res = await call("GET", "/v1/phosphate-records", {
      headers: bearer(mintToken("volunteer", { expiresIn: -10 })),
    });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("TOKEN_EXPIRED");
  });
});

describe("POST /v1/phosphate-records", () => {
  it("creates a record and returns it as reads do", async () => {
    const res = await create({ ...VALID, notes: "Field duplicate", photos: [PHOTO] });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe("Phosphate record created.");
    const r = res.body.data;
    expect(res.body.meta).toEqual({ id: r.id });
    expect(r).toEqual({
      id: r.id,
      lab_case_file_number: 4021,
      location_id: NORTH,
      measured_at: "2026-07-14T17:20:00.000Z",
      analysis_date: "2026-07-20",
      analyte_id: "TOTAL-P",
      analyte_level: 0.042,
      unit: "mg/L",
      notes: "Field duplicate",
      photos: [PHOTO],
      location: NORTH_LOCATION,
    });
  });

  it("notes and photos default to null and []", async () => {
    const r = await newRecord();
    expect(r).toMatchObject({ notes: null, photos: [] });
  });

  it("unknown location_id → 400 PHOSPHATE_LOCATION_UNKNOWN", async () => {
    const res = await create({ ...VALID, location_id: UNKNOWN_LOCATION });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: "PHOSPHATE_LOCATION_UNKNOWN",
      message: "No sampling location matches the location_id provided.",
      details: { field: "location_id", received: UNKNOWN_LOCATION },
    });
  });

  it("unknown photo → 400 INVALID_FIELD naming the position", async () => {
    const res = await create({ ...VALID, photos: [PHOTO, UNKNOWN_UPLOAD] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: "INVALID_FIELD",
      message: "photos.1 must be an existing upload",
      details: { field: "photos" },
    });
  });

  it.each([
    ["missing location_id", { ...VALID, location_id: undefined }, "MISSING_FIELD", "location_id"],
    ["missing measured_at", { ...VALID, measured_at: undefined }, "MISSING_FIELD", "measured_at"],
    ["the v2 loc_id", { ...VALID, location_id: undefined, loc_id: NORTH }, "MISSING_FIELD", "location_id"],
    ["a v2 measurement_date", { ...VALID, measurement_date: "2026-07-14T00:00:00Z" }, "INVALID_FIELD", "measurement_date"],
    ["a nested location", { ...VALID, location: NORTH_LOCATION }, "INVALID_FIELD", "location"],
    ["a malformed location_id", { ...VALID, location_id: "north" }, "INVALID_ID", "location_id"],
    ["measured_at without an offset", { ...VALID, measured_at: "2026-07-14T10:20:00" }, "INVALID_FIELD", "measured_at"],
    ["analysis_date as a timestamp", { ...VALID, analysis_date: "2026-07-20T00:00:00Z" }, "INVALID_FIELD", "analysis_date"],
    ["a numeric string level", { ...VALID, analyte_level: "0.04" }, "INVALID_FIELD", "analyte_level"],
    ["a fractional case number", { ...VALID, lab_case_file_number: 1.5 }, "INVALID_FIELD", "lab_case_file_number"],
    ["a case number past int32", { ...VALID, lab_case_file_number: 2 ** 31 }, "INVALID_FIELD", "lab_case_file_number"],
    ["a 51-character unit", { ...VALID, unit: "u".repeat(51) }, "INVALID_FIELD", "unit"],
    ["a NUL in notes", { ...VALID, notes: "\u0000" }, "INVALID_FIELD", "notes"],
  ])("%s → 400 %s", async (_name, body, code, field) => {
    const res = await create(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code, details: { field } });
  });

  it("guest → 401, before validation", async () => {
    const res = await create({}, {});
    expect(res.status).toBe(401);
  });
});

describe("PATCH /v1/phosphate-records/{id}", () => {
  it("updates only the fields sent and returns the joined record", async () => {
    const r = await newRecord();
    const res = await patch(r.id, { location_id: SOUTH, analyte_level: 0.05, notes: "rerun" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ message: "Phosphate record updated.", meta: { id: r.id } });
    expect(res.body.data).toEqual({
      ...r,
      location_id: SOUTH,
      analyte_level: 0.05,
      notes: "rerun",
      location: SOUTH_LOCATION,
    });
  });

  it("an empty body returns the record unchanged", async () => {
    const r = await newRecord();
    const res = await patch(r.id, {});
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(r);
  });

  it("notes can be cleared; required fields can't be nulled", async () => {
    const r = await newRecord({ notes: "x" });
    expect((await patch(r.id, { notes: null })).body.data.notes).toBeNull();
    const res = await patch(r.id, { unit: null });
    expect(res.status).toBe(400);
    expect(res.body.error.details.field).toBe("unit");
  });

  it("unknown location_id → 400 PHOSPHATE_LOCATION_UNKNOWN", async () => {
    const r = await newRecord();
    const res = await patch(r.id, { location_id: UNKNOWN_LOCATION });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("PHOSPHATE_LOCATION_UNKNOWN");
  });

  it("unknown id → 404, with or without fields", async () => {
    for (const body of [{ notes: "x" }, {}]) {
      const res = await patch(MISSING_RECORD, body);
      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({ code: "PHOSPHATE_RECORD_NOT_FOUND", message: "Record not found" });
    }
  });

  it("volunteer → 403; malformed id → 400 INVALID_ID", async () => {
    const r = await newRecord();
    expect((await patch(r.id, { notes: "x" }, volunteer)).status).toBe(403);
    const bad = await patch("123", { notes: "x" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: "INVALID_ID", message: "Invalid id" });
  });
});

describe("DELETE /v1/phosphate-records/{id}", () => {
  it("admin → 204, then 404; volunteer → 403", async () => {
    const r = await newRecord();
    expect((await call("DELETE", `/v1/phosphate-records/${r.id}`, { headers: volunteer })).status).toBe(403);
    const first = await call("DELETE", `/v1/phosphate-records/${r.id}`, { headers: admin });
    expect(first.status).toBe(204);
    expect(first.text).toBe("");
    const again = await call("DELETE", `/v1/phosphate-records/${r.id}`, { headers: admin });
    expect(again.status).toBe(404);
  });
});

describe("database failures", () => {
  it.each([
    ["GET", "/v1/phosphate-records", undefined, "PHOSPHATE_READ_FAILED"],
    // The location lookup runs first, and reports as a read failure (as in v2).
    ["POST", "/v1/phosphate-records", VALID, "PHOSPHATE_READ_FAILED"],
    ["PATCH", `/v1/phosphate-records/${MISSING_RECORD}`, { notes: "x" }, "PHOSPHATE_UPDATE_FAILED"],
    ["DELETE", `/v1/phosphate-records/${MISSING_RECORD}`, undefined, "PHOSPHATE_DELETE_FAILED"],
  ])("%s %s → 500 %s with no internals", async (method, path, body, code) => {
    const broken = createDb("postgres://lwc:hunter2@127.0.0.1:1/none");
    try {
      const res = await createApp({ db: broken.db, storage }).request(path, {
        method,
        headers: { ...admin, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      expect(res.status).toBe(500);
      const { error } = (await res.json()) as Json;
      expect(error.code).toBe(code);
      expect(error.details).toBeUndefined();
      expect(JSON.stringify(error)).not.toContain("hunter2");
    } finally {
      await broken.pool.end();
    }
  });
});

describe("spec", () => {
  it("documents roles and components", () => {
    const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } });
    const paths = doc.paths as Record<string, Record<string, Json>>;
    expect(paths["/v1/phosphate-records"]!.get!["x-required-role"]).toBeUndefined();
    expect(paths["/v1/phosphate-records"]!.post!["x-required-role"]).toBe("volunteer");
    expect(paths["/v1/phosphate-records/{id}"]!.patch!["x-required-role"]).toBe("admin");
    expect(paths["/v1/phosphate-records/{id}"]!.delete!["x-required-role"]).toBe("admin");
    for (const name of ["PhosphateRecord", "PhosphateCreate", "PhosphateUpdate", "Location"]) {
      expect(doc.components?.schemas).toHaveProperty(name);
    }
  });
});
