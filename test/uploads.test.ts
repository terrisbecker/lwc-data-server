/**
 * /v1/uploads against a migrated database (CHANGELOG-v3.md §4 "Uploads"). S3 is a
 * stub passed to createApp.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { createApp } from "../src/app";
import { createDb, type Db } from "../src/db/index";
import { uploads, userAccounts } from "../src/db/schema";
import { ADMIN_ID, VOLUNTEER_ID, bearer, mintToken } from "./helpers/auth";
import { migratedDb } from "./helpers/db";
import { stubStorage } from "./helpers/storage";

const UNKNOWN = "00000000-0000-4000-8000-00000000cfff";

let db: Db;
let end: () => Promise<void>;
let app: ReturnType<typeof createApp>;

const storage = stubStorage();
const volunteer = bearer(mintToken("volunteer"));
const admin = bearer(mintToken("admin"));

beforeAll(async () => {
  ({ db, end } = await migratedDb());
  // The token subjects, so uploads can reference them.
  await db.insert(userAccounts).values([
    { id: VOLUNTEER_ID, email: "volunteer@example.org", password_hash: "x" },
    { id: ADMIN_ID, email: "admin@example.org", password_hash: "x", role: "admin" },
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
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, text, body: (text ? JSON.parse(text) : undefined) as Json };
}

const JPEG = { filename: "scum.jpg", content_type: "image/jpeg", size_bytes: 2048 };
const PDF = { filename: "lab.pdf", content_type: "application/pdf", size_bytes: 10 * 1024 * 1024 };

const presign = (files: unknown, headers: Record<string, string> = volunteer) =>
  call("POST", "/v1/uploads/presigned-urls", { body: { files }, headers });
const confirm = (upload_ids: unknown, headers: Record<string, string> = volunteer) =>
  call("POST", "/v1/uploads/confirm", { body: { upload_ids }, headers });

async function presignIds(files: unknown[], headers: Record<string, string> = volunteer): Promise<string[]> {
  const res = await presign(files, headers);
  expect(res.status).toBe(201);
  return res.body.data.map((d: Json) => d.upload_id);
}

describe("POST /v1/uploads/presigned-urls", () => {
  it("records pending uploads and issues a PUT URL for each", async () => {
    const res = await presign([JPEG, PDF]);
    expect(res.status).toBe(201);
    expect(res.body.message).toBe("Upload URLs issued.");
    expect(res.body.meta).toEqual({ count: 2, expires_in_seconds: 300 });

    const [jpeg, pdf] = res.body.data as Json[];
    expect(Object.keys(jpeg!).sort()).toEqual(["object_key", "presigned_url", "upload_id"]);
    expect(jpeg!.object_key).toBe(`uploads/${VOLUNTEER_ID}/${jpeg!.upload_id}.jpg`);
    expect(pdf!.object_key).toBe(`uploads/${VOLUNTEER_ID}/${pdf!.upload_id}.pdf`);
    expect(jpeg!.presigned_url).toBe(`https://s3.test/put/${jpeg!.object_key}?content-type=image%2Fjpeg`);

    const [row] = await db.select().from(uploads).where(eq(uploads.id, jpeg!.upload_id));
    expect(row).toMatchObject({
      user_id: VOLUNTEER_ID,
      original_name: "scum.jpg",
      object_key: jpeg!.object_key,
      content_type: "image/jpeg",
      size_bytes: 2048,
      status: "pending",
    });
  });

  it.each([
    ["no files", [], "INVALID_FIELD", "files"],
    ["11 files", Array(11).fill(JPEG), "INVALID_FIELD", "files"],
    ["a disallowed type", [{ ...JPEG, content_type: "text/html" }], "INVALID_FIELD", "files.0.content_type"],
    ["an empty file", [{ ...JPEG, size_bytes: 0 }], "INVALID_FIELD", "files.0.size_bytes"],
    ["a file over 10 MB", [{ ...JPEG, size_bytes: 10 * 1024 * 1024 + 1 }], "INVALID_FIELD", "files.0.size_bytes"],
    ["a NUL in the filename", [{ ...JPEG, filename: "a\u0000.jpg" }], "INVALID_FIELD", "files.0.filename"],
    ["v2 camelCase keys", [{ filename: "a.jpg", contentType: "image/jpeg", sizeBytes: 1 }], "INVALID_FIELD", "files.0.content_type"],
  ])("%s → 400 %s", async (_name, files, code, field) => {
    const res = await presign(files);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code, details: { field } });
  });

  it("missing files → 400 MISSING_FIELD", async () => {
    const res = await call("POST", "/v1/uploads/presigned-urls", { body: {}, headers: volunteer });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "MISSING_FIELD", message: "files is required" });
  });

  it("guest → 401, before validation", async () => {
    const res = await presign([], {});
    expect(res.status).toBe(401);
  });

  it("a token whose account was deleted → 401 TOKEN_INVALID, not a 500", async () => {
    const ghost = bearer(mintToken("volunteer", { claims: { sub: UNKNOWN } }));
    const res = await presign([JPEG], ghost);
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ code: "TOKEN_INVALID", message: "Unauthorized" });
  });

  it("a signing failure → 500 UPLOADS_PRESIGN_FAILED", async () => {
    const failing = stubStorage({ presignPut: () => Promise.reject(new Error("no credentials")) });
    const res = await createApp({ db, storage: failing }).request("/v1/uploads/presigned-urls", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...volunteer },
      body: JSON.stringify({ files: [JPEG] }),
    });
    expect(res.status).toBe(500);
    const { error } = (await res.json()) as Json;
    expect(error).toMatchObject({
      code: "UPLOADS_PRESIGN_FAILED",
      message: "Upload URLs could not be issued. Please try again.",
    });
  });
});

describe("POST /v1/uploads/confirm", () => {
  it("confirms your pending uploads and skips the rest", async () => {
    const [mine1, mine2] = await presignIds([JPEG, JPEG]);
    const [theirs] = await presignIds([JPEG], admin);
    await confirm([mine2]); // already confirmed by the time of the next call

    const res = await confirm([mine1, mine2, theirs, UNKNOWN]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: { confirmed: 1 },
      message: "Confirmed 1 of 4 uploads.",
      meta: { requested: 4, confirmed: 1, skipped: 3 },
    });

    const rows = await db.select().from(uploads).where(inArray(uploads.id, [mine1!, theirs!]));
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({
      [mine1!]: "confirmed",
      [theirs!]: "pending",
    });
  });

  it.each([
    ["an empty list", { upload_ids: [] }, "INVALID_FIELD", "upload_ids"],
    ["a malformed id", { upload_ids: ["x"] }, "INVALID_ID", "upload_ids.0"],
    ["the v2 key", { uploadIds: [UNKNOWN] }, "MISSING_FIELD", "upload_ids"],
  ])("%s → 400 %s", async (_name, body, code, field) => {
    const res = await call("POST", "/v1/uploads/confirm", { body, headers: volunteer });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code, details: { field } });
  });
});

describe("GET /v1/uploads", () => {
  it("lists only your confirmed uploads, newest first, paginated", async () => {
    await db.delete(uploads);
    const row = (n: number, user_id: string, status: "pending" | "confirmed", created_at: string) => ({
      id: `00000000-0000-4000-8000-0000000a000${n}`,
      user_id,
      original_name: `f${n}.jpg`,
      object_key: `uploads/${user_id}/f${n}.jpg`,
      content_type: "image/jpeg",
      size_bytes: n,
      status,
      created_at: new Date(created_at),
    });
    await db.insert(uploads).values([
      row(1, VOLUNTEER_ID, "confirmed", "2026-07-01T00:00:00Z"),
      row(2, VOLUNTEER_ID, "confirmed", "2026-08-01T00:00:00Z"),
      row(3, VOLUNTEER_ID, "confirmed", "2026-07-01T00:00:00Z"),
      row(4, VOLUNTEER_ID, "pending", "2026-09-01T00:00:00Z"),
      row(5, ADMIN_ID, "confirmed", "2026-09-01T00:00:00Z"),
    ]);

    const first = await call("GET", "/v1/uploads?limit=2", { headers: volunteer });
    expect(first.status).toBe(200);
    expect(first.body.message).toBe("Retrieved your uploads.");
    expect(first.body.data.map((u: Json) => u.original_name)).toEqual(["f2.jpg", "f3.jpg"]);
    expect(first.body.data[0]).toMatchObject({
      user_id: VOLUNTEER_ID,
      status: "confirmed",
      size_bytes: 2,
      created_at: "2026-08-01T00:00:00.000Z",
    });
    const second = await call("GET", `/v1/uploads?limit=2&cursor=${first.body.meta.next_cursor}`, {
      headers: volunteer,
    });
    expect(second.body.data.map((u: Json) => u.original_name)).toEqual(["f1.jpg"]);
    expect(second.body.meta).toEqual({ count: 1, next_cursor: null });

    const adminList = await call("GET", "/v1/uploads", { headers: admin });
    expect(adminList.body.data.map((u: Json) => u.original_name)).toEqual(["f5.jpg"]);
  });

  it("guest → 401; bad cursor → 400", async () => {
    expect((await call("GET", "/v1/uploads")).status).toBe(401);
    const bad = await call("GET", "/v1/uploads?cursor=nope", { headers: volunteer });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.field).toBe("query.cursor");
  });
});

describe("GET /v1/uploads/{id}/url", () => {
  it("serves any upload to any volunteer", async () => {
    const [theirs] = await presignIds([PDF], admin);
    const res = await call("GET", `/v1/uploads/${theirs}/url`, { headers: volunteer });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: {
        url: `https://s3.test/uploads/${ADMIN_ID}/${theirs}.pdf?filename=lab.pdf`,
        content_type: "application/pdf",
        original_name: "lab.pdf",
      },
      message: "Download URL issued.",
      meta: { expires_in_seconds: 900 },
    });
  });

  it("unknown → 404 UPLOAD_NOT_FOUND; malformed → 400 INVALID_ID; guest → 401", async () => {
    const unknown = await call("GET", `/v1/uploads/${UNKNOWN}/url`, { headers: volunteer });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toMatchObject({ code: "UPLOAD_NOT_FOUND", message: "Upload not found" });
    const bad = await call("GET", "/v1/uploads/x/url", { headers: volunteer });
    expect(bad.body.error).toMatchObject({ code: "INVALID_ID", message: "Invalid id" });
    expect((await call("GET", `/v1/uploads/${UNKNOWN}/url`)).status).toBe(401);
  });
});

describe("database failures", () => {
  it.each([
    ["GET", "/v1/uploads", undefined, "UPLOADS_LIST_FAILED"],
    ["POST", "/v1/uploads/presigned-urls", { files: [JPEG] }, "UPLOADS_PRESIGN_FAILED"],
    ["POST", "/v1/uploads/confirm", { upload_ids: [UNKNOWN] }, "UPLOADS_CONFIRM_FAILED"],
    ["GET", `/v1/uploads/${UNKNOWN}/url`, undefined, "UPLOADS_DOWNLOAD_URL_FAILED"],
  ])("%s %s → 500 %s with no internals", async (method, path, body, code) => {
    const broken = createDb("postgres://lwc:hunter2@127.0.0.1:1/none");
    try {
      const res = await createApp({ db: broken.db, storage }).request(path, {
        method,
        headers: { ...volunteer, ...(body ? { "Content-Type": "application/json" } : {}) },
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
  it("every uploads route needs a volunteer", () => {
    const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } });
    const paths = doc.paths as Record<string, Record<string, Json>>;
    expect(paths["/v1/uploads"]!.get!["x-required-role"]).toBe("volunteer");
    expect(paths["/v1/uploads/presigned-urls"]!.post!["x-required-role"]).toBe("volunteer");
    expect(paths["/v1/uploads/confirm"]!.post!["x-required-role"]).toBe("volunteer");
    expect(paths["/v1/uploads/{id}/url"]!.get!["x-required-role"]).toBe("volunteer");
    for (const name of ["Upload", "UploadStatus", "UploadContentType", "PresignRequest", "PresignedPut", "ConfirmRequest", "PresignedGet"]) {
      expect(doc.components?.schemas).toHaveProperty(name);
    }
  });
});
