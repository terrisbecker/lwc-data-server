/**
 * /v1/users against a migrated database (CHANGELOG-v3.md §4 "Users and login").
 * Admin only; every user object carries `role`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app";
import { createDb, type Db } from "../src/db/index";
import { uploads, userAccounts } from "../src/db/schema";
import { BCRYPT_ROUNDS } from "../src/routes/auth/password";
import { bearer, mintToken } from "./helpers/auth";
import { migratedDb } from "./helpers/db";
import { stubStorage } from "./helpers/storage";

const MISSING_USER = "00000000-0000-4000-8000-00000000dfff";

let db: Db;
let end: () => Promise<void>;
let app: ReturnType<typeof createApp>;

const admin = bearer(mintToken("admin"));
const volunteer = bearer(mintToken("volunteer"));

beforeAll(async () => {
  ({ db, end } = await migratedDb());
});
afterAll(async () => end?.());

beforeEach(() => {
  app = createApp({
    db,
    storage: stubStorage(),
    apiRateLimit: { windowMs: 60_000, max: 10_000 },
    loginRateLimit: { windowMs: 60_000, max: 10_000 },
  });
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

let seq = 0;
const email = () => `user${++seq}@example.org`;

const create = (body: unknown, headers: Record<string, string> = admin) =>
  call("POST", "/v1/users", { body, headers });
const patch = (id: string, body: unknown, headers: Record<string, string> = admin) =>
  call("PATCH", `/v1/users/${id}`, { body, headers });
const login = (address: string, password: string) =>
  call("POST", "/v1/auth/login", { body: { email: address, password } });

async function newUser(body: Json = {}): Promise<Json> {
  const res = await create({ email: email(), password: "pw-1", ...body });
  expect(res.status).toBe(201);
  return res.body.data;
}

describe("POST /v1/users", () => {
  it("creates a volunteer by default, without the password hash", async () => {
    const address = email();
    const res = await create({ email: address, password: "pw-1", name: "Ada" });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe("User created.");
    const u = res.body.data;
    expect(res.body.meta).toEqual({ id: u.id });
    expect(Object.keys(u).sort()).toEqual(["created_at", "email", "id", "is_active", "name", "role", "updated_at"]);
    expect(u).toMatchObject({ email: address, name: "Ada", is_active: true, role: "volunteer" });
    expect(res.text).not.toContain("password");

    const [row] = await db.select().from(userAccounts).where(eq(userAccounts.id, u.id));
    expect(bcrypt.getRounds(row!.password_hash)).toBe(BCRYPT_ROUNDS);
  });

  it("takes a role, and the new user can log in with it", async () => {
    const address = email();
    const u = (await create({ email: address, password: "pw-2", role: "admin" })).body.data;
    expect(u.role).toBe("admin");
    const res = await login(address, "pw-2");
    expect(res.status).toBe(200);
    expect(res.body.data.user).toEqual({ id: u.id, email: address, role: "admin" });
  });

  it("a taken email → 409 USER_EMAIL_TAKEN", async () => {
    const address = email();
    await create({ email: address, password: "x" });
    const res = await create({ email: address, password: "y" });
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({
      message: "Email already in use",
      code: "USER_EMAIL_TAKEN",
      requestId: expect.any(String),
    });
  });

  it.each([
    ["missing email", { password: "x" }, "MISSING_FIELD", "email"],
    ["empty password", { email: "a@b.c", password: "" }, "MISSING_FIELD", "password"],
    ["an unknown role", { email: "a@b.c", password: "x", role: "owner" }, "INVALID_FIELD", "role"],
    ["v2 roles[]", { email: "a@b.c", password: "x", roles: ["admin"] }, "INVALID_FIELD", "roles"],
    ["a NUL in the email", { email: "a\u0000@b.c", password: "x" }, "INVALID_FIELD", "email"],
    ["is_active on create", { email: "a@b.c", password: "x", is_active: false }, "INVALID_FIELD", "is_active"],
  ])("%s → 400 %s", async (_name, body, code, field) => {
    const res = await create(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code, details: { field } });
  });

  it("a NUL character names the rule", async () => {
    const res = await create({ email: "a\u0000@b.c", password: "x" });
    expect(res.body.error).toMatchObject({
      code: "INVALID_FIELD",
      message: "email must not contain NUL characters",
    });
  });

  it("volunteer → 403, guest → 401, both before validation", async () => {
    expect((await create({}, volunteer)).status).toBe(403);
    expect((await create({}, {})).status).toBe(401);
  });
});

describe("GET /v1/users", () => {
  it("pages newest first", async () => {
    await db.delete(userAccounts);
    const at = (iso: string) => new Date(iso);
    const row = (n: number, created_at: Date) => ({
      id: `00000000-0000-4000-8000-0000000b000${n}`,
      email: `list${n}@example.org`,
      password_hash: "x",
      created_at,
    });
    await db
      .insert(userAccounts)
      .values([
        row(1, at("2026-01-01T00:00:00Z")),
        row(2, at("2026-03-01T00:00:00Z")),
        row(3, at("2026-02-01T00:00:00Z")),
      ]);

    const first = await call("GET", "/v1/users?limit=2", { headers: admin });
    expect(first.status).toBe(200);
    expect(first.body.message).toBe("Retrieved users.");
    expect(first.body.data.map((u: Json) => u.email)).toEqual(["list2@example.org", "list3@example.org"]);
    expect(first.body.data[0]).toMatchObject({ role: "volunteer", created_at: "2026-03-01T00:00:00.000Z" });
    expect(first.text).not.toContain("password");

    const second = await call("GET", `/v1/users?limit=2&cursor=${first.body.meta.next_cursor}`, { headers: admin });
    expect(second.body.data.map((u: Json) => u.email)).toEqual(["list1@example.org"]);
    expect(second.body.meta.next_cursor).toBeNull();
  });

  it("volunteer → 403; expired admin token → 401 TOKEN_EXPIRED", async () => {
    expect((await call("GET", "/v1/users", { headers: volunteer })).status).toBe(403);
    const expired = await call("GET", "/v1/users", { headers: bearer(mintToken("admin", { expiresIn: -10 })) });
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe("TOKEN_EXPIRED");
  });
});

describe("PATCH /v1/users/{id}", () => {
  it("updates only the fields sent, including role", async () => {
    const u = await newUser({ name: "Before" });
    const res = await patch(u.id, { role: "admin", is_active: false });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ message: "User updated.", meta: { id: u.id } });
    expect(res.body.data).toMatchObject({ id: u.id, email: u.email, name: "Before", role: "admin", is_active: false });
    expect(new Date(res.body.data.updated_at) >= new Date(u.updated_at)).toBe(true);
  });

  it("a role change shows at the next login", async () => {
    const u = await newUser({ password: "pw-3" });
    await patch(u.id, { role: "admin" });
    expect((await login(u.email, "pw-3")).body.data.user.role).toBe("admin");
  });

  it("a new password replaces the old one", async () => {
    const u = await newUser({ password: "old" });
    expect((await patch(u.id, { password: "new" })).status).toBe(200);
    expect((await login(u.email, "old")).status).toBe(401);
    expect((await login(u.email, "new")).status).toBe(200);
  });

  it("name can be cleared; an empty body returns the user unchanged", async () => {
    const u = await newUser({ name: "Ada" });
    expect((await patch(u.id, { name: null })).body.data.name).toBeNull();
    const same = await patch(u.id, {});
    expect(same.status).toBe(200);
    expect(same.body.data).toMatchObject({ id: u.id, name: null });
  });

  it("another user's email → 409 USER_EMAIL_TAKEN", async () => {
    const a = await newUser();
    const b = await newUser();
    const res = await patch(b.id, { email: a.email });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("USER_EMAIL_TAKEN");
  });

  it.each([
    ["an unknown role", { role: "owner" }, "INVALID_FIELD", "role"],
    ["an empty email", { email: "" }, "MISSING_FIELD", "email"],
    ["a null is_active", { is_active: null }, "INVALID_FIELD", "is_active"],
    ["the password hash", { password_hash: "x" }, "INVALID_FIELD", "password_hash"],
  ])("%s → 400 %s", async (_name, body, code, field) => {
    const u = await newUser();
    const res = await patch(u.id, body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code, details: { field } });
  });

  it("unknown id → 404 USER_NOT_FOUND, with or without fields", async () => {
    for (const body of [{ name: "x" }, {}]) {
      const res = await patch(MISSING_USER, body);
      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({ code: "USER_NOT_FOUND", message: "User not found" });
    }
  });

  it("malformed id → 400 INVALID_ID; volunteer → 403", async () => {
    const bad = await patch("x", { name: "y" });
    expect(bad.body.error).toMatchObject({ code: "INVALID_ID", message: "Invalid id" });
    const u = await newUser();
    expect((await patch(u.id, { name: "y" }, volunteer)).status).toBe(403);
  });
});

describe("DELETE /v1/users/{id}", () => {
  it("deletes the user and their uploads; then 404", async () => {
    const u = await newUser();
    await db.insert(uploads).values({
      user_id: u.id,
      original_name: "a.jpg",
      object_key: `uploads/${u.id}/a.jpg`,
      content_type: "image/jpeg",
      size_bytes: 1,
    });
    const del = () => call("DELETE", `/v1/users/${u.id}`, { headers: admin });
    const first = await del();
    expect(first.status).toBe(204);
    expect(first.text).toBe("");
    expect(await db.select().from(uploads).where(eq(uploads.user_id, u.id))).toEqual([]);
    const again = await del();
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe("USER_NOT_FOUND");
  });

  it("volunteer → 403", async () => {
    const u = await newUser();
    expect((await call("DELETE", `/v1/users/${u.id}`, { headers: volunteer })).status).toBe(403);
  });
});

describe("database failures", () => {
  it.each([
    ["GET", "/v1/users", undefined, "USERS_READ_FAILED"],
    ["POST", "/v1/users", { email: "a@b.c", password: "x" }, "USERS_CREATE_FAILED"],
    ["PATCH", `/v1/users/${MISSING_USER}`, { name: "x" }, "USERS_UPDATE_FAILED"],
    ["DELETE", `/v1/users/${MISSING_USER}`, undefined, "USERS_DELETE_FAILED"],
  ])("%s %s → 500 %s with no internals", async (method, path, body, code) => {
    const broken = createDb("postgres://lwc:hunter2@127.0.0.1:1/none");
    try {
      const res = await createApp({ db: broken.db, storage: stubStorage() }).request(path, {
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
  it("every users route is admin only, and User carries role", () => {
    const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } });
    const paths = doc.paths as Record<string, Record<string, Json>>;
    for (const [path, method] of [
      ["/v1/users", "get"],
      ["/v1/users", "post"],
      ["/v1/users/{id}", "patch"],
      ["/v1/users/{id}", "delete"],
    ] as const) {
      expect(paths[path]![method]!["x-required-role"]).toBe("admin");
    }
    expect(Object.keys(paths["/v1/users/{id}"]!.patch!.responses).sort()).toEqual([
      "200", "400", "401", "403", "404", "409", "413", "415", "429", "500",
    ]);
    const userSchema = (doc.components?.schemas as Json).User;
    expect(userSchema.required).toContain("role");
    expect(Object.keys(userSchema.properties)).not.toContain("password_hash");
  });
});
