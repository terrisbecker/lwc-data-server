/**
 * POST /v1/auth/login against a migrated database (CHANGELOG-v3.md §4 "Users and
 * login", §6). Covers the v3 role claim and the deliberately vague 401.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { createApp } from "../src/app";
import { createDb, type Db } from "../src/db/index";
import { userAccounts, type Role } from "../src/db/schema";
import { BCRYPT_ROUNDS, timingDummyHash } from "../src/routes/auth/password";
import { bearer } from "./helpers/auth";
import { migratedDb } from "./helpers/db";
import { addTestRoutes } from "./helpers/test-routes";

const PASSWORD = "correct horse battery staple";
const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const VOLUNTEER = "00000000-0000-4000-8000-0000000000a2";
const INACTIVE = "00000000-0000-4000-8000-0000000000a3";
const SLOW = "00000000-0000-4000-8000-0000000000a4";

let db: Db;
let end: () => Promise<void>;
let app: ReturnType<typeof createApp>;

async function addUser(id: string, email: string, role: Role, opts: { active?: boolean; rounds?: number } = {}) {
  await db.insert(userAccounts).values({
    id,
    email,
    role,
    is_active: opts.active ?? true,
    // Low cost keeps the suite fast; compare reads the cost from the hash.
    password_hash: await bcrypt.hash(PASSWORD, opts.rounds ?? 4),
  });
}

beforeAll(async () => {
  ({ db, end } = await migratedDb());
  await addUser(ADMIN, "admin@example.org", "admin");
  await addUser(VOLUNTEER, "vol@example.org", "volunteer");
  await addUser(INACTIVE, "gone@example.org", "volunteer", { active: false });
  await addUser(SLOW, "slow@example.org", "volunteer", { rounds: BCRYPT_ROUNDS });
});
afterAll(async () => end?.());

beforeEach(() => {
  app = createApp({ db, loginRateLimit: { windowMs: 60_000, max: 1000 } });
});

let consoleError: MockInstance;
beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

function login(body: unknown, headers: Record<string, string> = {}) {
  return app.request("/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /v1/auth/login", () => {
  it.each([
    ["admin@example.org", ADMIN, "admin"],
    ["vol@example.org", VOLUNTEER, "volunteer"],
  ] as const)("%s → 200 with a single role and a v3 token", async (email, id, role) => {
    const res = await login({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { token: string; user: unknown }; message: string };
    expect(body.message).toBe("Signed in.");
    expect(body.data.user).toEqual({ id, email, role });

    const claims = jwt.verify(body.data.token, process.env.JWT_SECRET!, { algorithms: ["HS256"] }) as jwt.JwtPayload;
    expect(claims).toMatchObject({ sub: id, email, role });
    expect(claims.roles).toBeUndefined();
    expect(claims.exp! - claims.iat!).toBe(8 * 60 * 60);
  });

  it("the token it issues is accepted on a role-protected route", async () => {
    const { data } = (await (await login({ email: "vol@example.org", password: PASSWORD })).json()) as {
      data: { token: string };
    };
    const res = await addTestRoutes(createApp({ db })).request("/v1/things", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...bearer(data.token) },
      body: JSON.stringify({ name: "x", level: "no", value: 1 }),
    });
    expect(res.status).toBe(201);
  });

  it("unknown email and wrong password give byte-identical 401s", async () => {
    const headers = { "X-Request-Id": "same-request-id-1" };
    const unknown = await login({ email: "nobody@example.org", password: PASSWORD }, headers);
    const wrong = await login({ email: "admin@example.org", password: "nope" }, headers);
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    const a = await unknown.text();
    expect(a).toBe(await wrong.text());
    expect(JSON.parse(a)).toEqual({
      error: { message: "Invalid email or password", code: "INVALID_CREDENTIALS", requestId: "same-request-id-1" },
    });
  });

  it("an inactive account is 403 only with the right password", async () => {
    const right = await login({ email: "gone@example.org", password: PASSWORD });
    expect(right.status).toBe(403);
    expect(((await right.json()) as { error: { code: string } }).error.code).toBe("ACCOUNT_INACTIVE");
    const wrong = await login({ email: "gone@example.org", password: "nope" });
    expect(wrong.status).toBe(401);
  });

  it("does the same bcrypt work for an unknown email as for a real account", async () => {
    // The dummy hash must be a real hash at the production cost (v2's wasn't).
    expect(bcrypt.getRounds(await timingDummyHash())).toBe(BCRYPT_ROUNDS);

    const time = async (email: string) => {
      const t = performance.now();
      await login({ email, password: "wrong" });
      return performance.now() - t;
    };
    await time("nobody@example.org"); // warm the dummy hash
    const real = Math.min(await time("slow@example.org"), await time("slow@example.org"));
    const unknown = Math.min(await time("nobody@example.org"), await time("nobody@example.org"));
    expect(unknown).toBeGreaterThan(real * 0.5);
  });

  it("ignores a stale bearer token", async () => {
    const res = await login({ email: "vol@example.org", password: PASSWORD }, bearer("stale.token.here"));
    expect(res.status).toBe(200);
  });

  it.each([
    ["missing email", { password: PASSWORD }, "MISSING_FIELD", "email is required"],
    ["empty password", { email: "a@b.c", password: "" }, "MISSING_FIELD", "password is required"],
    ["unknown property", { email: "a@b.c", password: "x", remember: true }, "INVALID_FIELD", "remember is not an allowed field"],
    ["non-string email", { email: 5, password: "x" }, "INVALID_FIELD", "email must be a string"],
  ])("%s → 400 %s", async (_name, body, code, message) => {
    const res = await login(body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: unknown }).error).toMatchObject({ code, message });
  });

  it("malformed JSON → 400 MALFORMED_JSON", async () => {
    const res = await login('{"email":');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("MALFORMED_JSON");
  });

  it("a database failure → 500 AUTH_LOGIN_FAILED with no internals", async () => {
    const broken = createDb("postgres://lwc:hunter2@127.0.0.1:1/none");
    try {
      const res = await createApp({ db: broken.db }).request("/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "admin@example.org", password: PASSWORD }),
      });
      expect(res.status).toBe(500);
      const { error } = (await res.json()) as { error: Record<string, unknown> };
      expect(error).toMatchObject({
        code: "AUTH_LOGIN_FAILED",
        message: "Sign-in could not be completed. Please try again.",
      });
      expect(error.details).toBeUndefined();
      const logged = consoleError.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toContain("AUTH_LOGIN_FAILED");
      expect(logged).not.toContain("hunter2");
    } finally {
      await broken.pool.end();
    }
  });

  it("is rate limited to its own bucket", async () => {
    const limited = createApp({ db, loginRateLimit: { windowMs: 60_000, max: 2 } });
    const attempt = () =>
      limited.request("/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "nobody@example.org", password: "x" }),
      });
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
  });
});

describe("spec", () => {
  it("documents the login route as public, with its request and errors", () => {
    const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } });
    const op = (doc.paths as Record<string, Record<string, Record<string, unknown>>>)["/v1/auth/login"]!.post!;
    expect(op["x-required-role"]).toBeUndefined();
    expect(op.security).toEqual([]);
    expect(Object.keys(op.responses as object).sort()).toEqual(["200", "400", "401", "403", "413", "415", "429", "500"]);
    expect(doc.components?.schemas).toHaveProperty("LoginRequest");
    expect(doc.components?.schemas).toHaveProperty("LoginResult");
  });
});
