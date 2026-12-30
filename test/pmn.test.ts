/**
 * /v1/pmn-records and /v1/scum-photos/{id}/url against a migrated database
 * (CHANGELOG-v3.md §4 "PMN records"). S3 is a stub passed to createApp.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { createApp } from "../src/app";
import { createDb, type Db } from "../src/db/index";
import { pmnRecords, uploads, userAccounts } from "../src/db/schema";
import { pacificDate } from "../src/routes/pmn/pmn.service";
import { bearer, mintToken } from "./helpers/auth";
import { migratedDb } from "./helpers/db";
import { stubStorage } from "./helpers/storage";

const OWNER = "00000000-0000-4000-8000-0000000000b1";
const IMAGE = "00000000-0000-4000-8000-00000000c001"; // confirmed image/jpeg
const IMAGE_2 = "00000000-0000-4000-8000-00000000c002"; // confirmed image/png
const PENDING = "00000000-0000-4000-8000-00000000c003"; // pending image
const PDF = "00000000-0000-4000-8000-00000000c004"; // confirmed application/pdf
const UNKNOWN = "00000000-0000-4000-8000-00000000cfff"; // no such upload
const MISSING_RECORD = "00000000-0000-4000-8000-00000000dfff";

let db: Db;
let end: () => Promise<void>;
let app: ReturnType<typeof createApp>;

const storage = stubStorage();

const volunteer = bearer(mintToken("volunteer"));
const admin = bearer(mintToken("admin"));

beforeAll(async () => {
  ({ db, end } = await migratedDb());
  await db.insert(userAccounts).values({ id: OWNER, email: "owner@example.org", password_hash: "x" });
  const upload = (id: string, content_type: string, status: "pending" | "confirmed") => ({
    id,
    user_id: OWNER,
    original_name: `${id.slice(-4)}.bin`,
    object_key: `uploads/${OWNER}/${id}`,
    content_type,
    size_bytes: 10,
    status,
  });
  await db
    .insert(uploads)
    .values([
      upload(IMAGE, "image/jpeg", "confirmed"),
      upload(IMAGE_2, "image/png", "confirmed"),
      upload(PENDING, "image/jpeg", "pending"),
      upload(PDF, "application/pdf", "confirmed"),
    ]);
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
    body: opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, text, body: (text ? JSON.parse(text) : undefined) as Json };
}

const create = (body: unknown, headers: Record<string, string> = volunteer) => call("POST", "/v1/pmn-records", { body, headers });
const patch = (id: string, body: unknown, headers: Record<string, string> = admin) => call("PATCH", `/v1/pmn-records/${id}`, { body, headers });

async function newRecord(body: Json = {}): Promise<Json> {
  const res = await create(body);
  expect(res.status).toBe(201);
  return res.body.data;
}

describe("GET /v1/pmn-records", () => {
  beforeEach(async () => {
    await db.delete(pmnRecords);
  });

  it("is public and empty at first", async () => {
    const res = await call("GET", "/v1/pmn-records");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: [],
      message: "Retrieved PMN records.",
      meta: { count: 0, next_cursor: null },
    });
  });

  it("pages newest first, undated last, until next_cursor is null", async () => {
    const dates = ["2026-07-01", null, "2026-08-15", "2026-07-01", null, "2025-06-30"];
    for (const sampled_on of dates) await newRecord({ sampled_on });

    const seen: Json[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = cursor ? `?limit=4&cursor=${cursor}` : "?limit=4";
      const res = await call("GET", `/v1/pmn-records${q}`);
      expect(res.status).toBe(200);
      seen.push(...res.body.data);
      expect(res.body.meta.count).toBe(res.body.data.length);
      cursor = res.body.meta.next_cursor;
      pages++;
    } while (cursor);

    expect(pages).toBe(2);
    expect(seen.map((r) => r.sampled_on)).toEqual(["2026-08-15", "2026-07-01", "2026-07-01", "2025-06-30", null, null]);
    expect(new Set(seen.map((r) => r.id)).size).toBe(6);
    // Ties on sampled_on break on id, descending.
    expect(seen[1]!.id > seen[2]!.id).toBe(true);
    expect(seen[4]!.id > seen[5]!.id).toBe(true);
  });

  it("filters on has_scum and echoes it in meta.filters", async () => {
    await newRecord({ has_scum: true });
    await newRecord({});
    const yes = await call("GET", "/v1/pmn-records?has_scum=true");
    expect(yes.body.data).toHaveLength(1);
    expect(yes.body.data[0].has_scum).toBe(true);
    expect(yes.body.meta).toEqual({ count: 1, next_cursor: null, filters: { has_scum: true } });
    const no = await call("GET", "/v1/pmn-records?has_scum=false");
    expect(no.body.data.map((r: Json) => r.has_scum)).toEqual([false]);
  });

  it.each([
    ["has_scum=yes", "query.has_scum"],
    ["limit=0", "query.limit"],
    ["limit=1001", "query.limit"],
    ["cursor=not-a-cursor", "query.cursor"],
  ])("?%s → 400 INVALID_FIELD", async (q, field) => {
    const res = await call("GET", `/v1/pmn-records?${q}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "INVALID_FIELD", details: { field } });
  });

  it("an invalid or expired token is 401, never a guest", async () => {
    const bad = await call("GET", "/v1/pmn-records", { headers: bearer("nope") });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe("TOKEN_INVALID");
    const expired = await call("GET", "/v1/pmn-records", { headers: bearer(mintToken("admin", { expiresIn: -10 })) });
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe("TOKEN_EXPIRED");
  });
});

describe("POST /v1/pmn-records", () => {
  it("creates a record: v3 field names, JSON numbers, enums", async () => {
    const res = await create({
      sampled_on: "2026-07-14",
      sampled_at: "2026-07-14T17:30:00.000Z",
      sampling_site: "North dock",
      air_temperature: 21.5,
      barometric_pressure: 1013.2,
      ph: 7.2,
      salt_ppt: 0.1,
      wind_speed: "5-10 mph",
      microcystis: "elevated",
      woronichinia: "no",
      photos: [PENDING],
    });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe("PMN record created.");
    const r = res.body.data;
    expect(res.body.meta).toEqual({ id: r.id });
    expect(r).toMatchObject({
      sampled_on: "2026-07-14",
      sampled_at: "2026-07-14T17:30:00.000Z",
      air_temperature: 21.5,
      barometric_pressure: 1013.2,
      ph: 7.2,
      salt_ppt: 0.1,
      microcystis: "elevated",
      woronichinia: "no",
      aphanizomenon: null,
      photos: [PENDING],
      has_scum: false,
      scum_photos: [],
    });
    expect(r).not.toHaveProperty("barometeric_pressure");
    expect(r).not.toHaveProperty("sample_date");
  });

  it("an empty body creates an empty record", async () => {
    const r = await newRecord({});
    expect(r).toMatchObject({ sampled_on: null, sampled_at: null, photos: [], has_scum: false });
  });

  describe("dates", () => {
    it("fills sampled_on with the Pacific date of sampled_at", async () => {
      // 03:00 UTC on the 15th is still the 14th in Pacific time.
      const r = await newRecord({ sampled_at: "2026-07-15T03:00:00Z" });
      expect(r.sampled_on).toBe("2026-07-14");
      expect(r.sampled_at).toBe("2026-07-15T03:00:00.000Z");
    });

    it("accepts an offset and returns UTC", async () => {
      const r = await newRecord({ sampled_at: "2026-01-05T08:15:00-08:00" });
      expect(r).toMatchObject({ sampled_on: "2026-01-05", sampled_at: "2026-01-05T16:15:00.000Z" });
    });

    it.each([
      ["a different date", { sampled_on: "2026-07-15", sampled_at: "2026-07-15T03:00:00Z" }],
      ["a null date", { sampled_on: null, sampled_at: "2026-07-15T03:00:00Z" }],
    ])("sampled_at with %s → 400 INVALID_FIELD", async (_name, body) => {
      const res = await create(body);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        code: "INVALID_FIELD",
        message: "sampled_on must be the Pacific date of sampled_at",
        details: { field: "sampled_on" },
      });
    });

    it.each([
      ["sampled_on", "2026-7-4"],
      ["sampled_on", "2026-07-14T00:00:00Z"],
      ["sampled_at", "2026-07-14T17:30:00"],
      ["sampled_at", "2026-07-14"],
    ])("%s = %s → 400 INVALID_FIELD", async (field, value) => {
      const res = await create({ [field]: value });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: "INVALID_FIELD", details: { field } });
    });

    it("pacificDate handles daylight saving", () => {
      expect(pacificDate(new Date("2026-03-08T07:59:00Z"))).toBe("2026-03-07"); // PST
      expect(pacificDate(new Date("2026-07-01T06:59:00Z"))).toBe("2026-06-30"); // PDT
      expect(pacificDate(new Date("2026-07-01T07:00:00Z"))).toBe("2026-07-01");
    });
  });

  describe("photos", () => {
    it("must reference existing uploads", async () => {
      const res = await create({ photos: [IMAGE, UNKNOWN] });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        code: "INVALID_FIELD",
        message: "photos.1 must be an existing upload",
        details: { field: "photos", errors: [{ field: "photos.1", message: "photos.1 must be an existing upload" }] },
      });
    });

    it("a non-UUID id → 400 INVALID_ID", async () => {
      const res = await create({ photos: ["nope"] });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: "INVALID_ID", details: { field: "photos.0" } });
    });

    it("at most 10", async () => {
      const res = await create({ photos: Array(11).fill(IMAGE) });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: "INVALID_FIELD", details: { field: "photos" } });
    });
  });

  describe("scum rules", () => {
    it("scum photos force has_scum to true", async () => {
      const r = await newRecord({ scum_photos: [IMAGE] });
      expect(r).toMatchObject({ has_scum: true, scum_photos: [IMAGE] });
    });

    it("has_scum true without photos is fine", async () => {
      expect((await newRecord({ has_scum: true })).has_scum).toBe(true);
    });

    it.each([
      ["has_scum false with scum photos", { has_scum: false, scum_photos: [IMAGE] }, "has_scum cannot be false when scum_photos is non-empty", "has_scum"],
      ["an upload in both arrays", { photos: [IMAGE], scum_photos: [IMAGE] }, "An upload cannot appear in both photos and scum_photos", "scum_photos"],
      ["a pending upload", { scum_photos: [PENDING] }, "Every scum photo must be a confirmed image upload", "scum_photos"],
      ["a PDF", { scum_photos: [PDF] }, "Every scum photo must be a confirmed image upload", "scum_photos"],
      ["an unknown upload", { scum_photos: [UNKNOWN] }, "Every scum photo must be a confirmed image upload", "scum_photos"],
    ])("%s → 400 PMN_SCUM_RULE_VIOLATION", async (_name, body, message, field) => {
      const res = await create(body);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: "PMN_SCUM_RULE_VIOLATION", message, details: { field } });
    });
  });

  it.each([
    ["a numeric string", { ph: "7.2" }, "INVALID_FIELD", "ph"],
    ["an unknown property", { id: MISSING_RECORD }, "INVALID_FIELD", "id"],
    ["the v2 misspelling", { barometeric_pressure: 1000 }, "INVALID_FIELD", "barometeric_pressure"],
    ["a v2 enum value", { microcystis: "Yes" }, "INVALID_FIELD", "microcystis"],
    ["a null array", { photos: null }, "INVALID_FIELD", "photos"],
    ["a NUL character", { general_comments: "a\u0000b" }, "INVALID_FIELD", "general_comments"],
  ])("%s → 400 %s", async (_name, body, code, field) => {
    const res = await create(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code, details: { field } });
  });

  it("guest → 401, before validation", async () => {
    const res = await create({ ph: "bad" }, {});
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("a body over 1MB → 413", async () => {
    const res = await create({ general_comments: "x".repeat(1024 * 1024 + 1) });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });
});

describe("PATCH /v1/pmn-records/{id}", () => {
  it("updates only the fields sent", async () => {
    const r = await newRecord({ sampling_site: "A", ph: 7 });
    const res = await patch(r.id, { ph: 7.5, microcystis: "yes" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ message: "PMN record updated.", meta: { id: r.id } });
    expect(res.body.data).toMatchObject({ id: r.id, sampling_site: "A", ph: 7.5, microcystis: "yes" });
  });

  it("an empty body returns the record unchanged", async () => {
    const r = await newRecord({ sampling_site: "A" });
    const res = await patch(r.id, {});
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(r);
  });

  it("checks the date rule against the merged record", async () => {
    const r = await newRecord({ sampled_at: "2026-07-14T17:30:00Z" });
    const moved = await patch(r.id, { sampled_on: "2026-07-20" });
    expect(moved.status).toBe(400);
    expect(moved.body.error.details.field).toBe("sampled_on");

    const cleared = await patch(r.id, { sampled_on: "2026-07-20", sampled_at: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({ sampled_on: "2026-07-20", sampled_at: null });

    const timed = await patch(r.id, { sampled_at: "2026-08-01T16:00:00Z" });
    expect(timed.body.data).toMatchObject({ sampled_on: "2026-08-01", sampled_at: "2026-08-01T16:00:00.000Z" });
  });

  it("checks the scum rules against the merged record", async () => {
    const r = await newRecord({ scum_photos: [IMAGE] });
    const res = await patch(r.id, { has_scum: false });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: "PMN_SCUM_RULE_VIOLATION",
      message: "has_scum cannot be false when scum_photos is non-empty",
    });

    const both = await patch(r.id, { photos: [IMAGE] });
    expect(both.body.error.message).toBe("An upload cannot appear in both photos and scum_photos");

    const clear = await patch(r.id, { has_scum: false, scum_photos: [] });
    expect(clear.status).toBe(200);
    expect(clear.body.data).toMatchObject({ has_scum: false, scum_photos: [] });

    // Omitting has_scum lets the server set it, on PATCH as on create (v2 returned
    // a 400 here because the merge kept the stored has_scum: false).
    const added = await patch(r.id, { scum_photos: [IMAGE_2] });
    expect(added.status).toBe(200);
    expect(added.body.data).toMatchObject({ has_scum: true, scum_photos: [IMAGE_2] });

    // Clearing the photos alone leaves has_scum as it was.
    const emptied = await patch(r.id, { scum_photos: [] });
    expect(emptied.body.data).toMatchObject({ has_scum: true, scum_photos: [] });

    // Explicit false with photos is still rejected.
    const explicit = await patch(r.id, { has_scum: false, scum_photos: [IMAGE_2] });
    expect(explicit.status).toBe(400);
    expect(explicit.body.error.message).toBe("has_scum cannot be false when scum_photos is non-empty");
  });

  it("volunteer → 403", async () => {
    const r = await newRecord();
    const res = await patch(r.id, { ph: 1 }, volunteer);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it("unknown id → 404 PMN_RECORD_NOT_FOUND", async () => {
    const res = await patch(MISSING_RECORD, { ph: 1 });
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: "PMN_RECORD_NOT_FOUND", message: "Record not found" });
  });

  it("malformed id → 400 INVALID_ID", async () => {
    const res = await patch("123", { ph: 1 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "INVALID_ID", message: "Invalid id" });
  });
});

describe("DELETE /v1/pmn-records/{id}", () => {
  it("admin → 204, then 404", async () => {
    const r = await newRecord();
    const del = () => call("DELETE", `/v1/pmn-records/${r.id}`, { headers: admin });
    const first = await del();
    expect(first.status).toBe(204);
    expect(first.text).toBe("");
    const again = await del();
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe("PMN_RECORD_NOT_FOUND");
  });

  it("volunteer → 403, guest → 401", async () => {
    const r = await newRecord();
    expect((await call("DELETE", `/v1/pmn-records/${r.id}`, { headers: volunteer })).status).toBe(403);
    expect((await call("DELETE", `/v1/pmn-records/${r.id}`)).status).toBe(401);
  });
});

describe("GET /v1/scum-photos/{id}/url", () => {
  it("serves an upload a record lists as a scum photo, publicly", async () => {
    await newRecord({ scum_photos: [IMAGE] });
    const res = await call("GET", `/v1/scum-photos/${IMAGE}/url`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: {
        url: `https://s3.test/uploads/${OWNER}/${IMAGE}?filename=c001.bin`,
        content_type: "image/jpeg",
        original_name: "c001.bin",
      },
      message: "Scum photo URL issued.",
      meta: { expires_in_seconds: 900 },
    });
  });

  it("an unknown upload and a non-scum upload give byte-identical 404s", async () => {
    await newRecord({ photos: [PDF] }); // referenced, but not as a scum photo
    const headers = { "X-Request-Id": "same-request-id-2" };
    const unknown = await call("GET", `/v1/scum-photos/${UNKNOWN}/url`, { headers });
    const notScum = await call("GET", `/v1/scum-photos/${PDF}/url`, { headers });
    expect(unknown.status).toBe(404);
    expect(notScum.status).toBe(404);
    expect(unknown.text).toBe(notScum.text);
    expect(unknown.body).toEqual({
      error: { message: "Scum photo not found", code: "PMN_SCUM_PHOTO_NOT_FOUND", requestId: "same-request-id-2" },
    });
  });

  it("stops serving once no record lists it", async () => {
    await db.delete(pmnRecords); // earlier tests reference IMAGE_2 too
    const r = await newRecord({ scum_photos: [IMAGE_2] });
    expect((await call("GET", `/v1/scum-photos/${IMAGE_2}/url`)).status).toBe(200);
    await patch(r.id, { has_scum: false, scum_photos: [] });
    expect((await call("GET", `/v1/scum-photos/${IMAGE_2}/url`)).status).toBe(404);
  });

  it("malformed id → 400 INVALID_ID", async () => {
    const res = await call("GET", "/v1/scum-photos/nope/url");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_ID");
  });

  it("a signing failure → 500 UPLOADS_DOWNLOAD_URL_FAILED", async () => {
    await newRecord({ scum_photos: [IMAGE] });
    const failing = stubStorage({ presignGet: () => Promise.reject(new Error("no credentials")) });
    const res = await createApp({ db, storage: failing }).request(`/v1/scum-photos/${IMAGE}/url`);
    expect(res.status).toBe(500);
    expect(((await res.json()) as Json).error.code).toBe("UPLOADS_DOWNLOAD_URL_FAILED");
  });
});

describe("database failures", () => {
  it.each([
    ["GET", "/v1/pmn-records", undefined, "PMN_READ_FAILED"],
    ["POST", "/v1/pmn-records", { ph: 7 }, "PMN_CREATE_FAILED"],
    ["PATCH", `/v1/pmn-records/${MISSING_RECORD}`, { ph: 7 }, "PMN_UPDATE_FAILED"],
    ["DELETE", `/v1/pmn-records/${MISSING_RECORD}`, undefined, "PMN_DELETE_FAILED"],
    ["GET", `/v1/scum-photos/${IMAGE}/url`, undefined, "PMN_SCUM_LOOKUP_FAILED"],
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
  it("documents roles, public routes and components", () => {
    const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } });
    const paths = doc.paths as Record<string, Record<string, Json>>;
    expect(paths["/v1/pmn-records"]!.get!["x-required-role"]).toBeUndefined();
    expect(paths["/v1/pmn-records"]!.post!["x-required-role"]).toBe("volunteer");
    expect(paths["/v1/pmn-records/{id}"]!.patch!["x-required-role"]).toBe("admin");
    expect(paths["/v1/pmn-records/{id}"]!.delete!["x-required-role"]).toBe("admin");
    expect(paths["/v1/scum-photos/{id}/url"]!.get!["x-required-role"]).toBeUndefined();
    expect(Object.keys(paths["/v1/pmn-records/{id}"]!.patch!.responses).sort()).toEqual([
      "200", "400", "401", "403", "404", "413", "415", "429", "500",
    ]);
    const record = (doc.components?.schemas as Json).PmnRecord.properties;
    expect(record.sampled_at.type).toEqual(["string", "null"]);
    expect(record.sampled_on.type).toEqual(["string", "null"]);
    for (const name of ["PmnRecord", "PmnInput", "CyanoLevel", "PresignedGet"]) {
      expect(doc.components?.schemas).toHaveProperty(name);
    }
  });
});
