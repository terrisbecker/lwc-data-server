/**
 * The shared v3 HTTP layer (step 3b): middleware chain, error envelope, the Zod →
 * error-code mapping, and the spec that defineRoute writes. Runs against a
 * test-only router (helpers/test-routes.ts); no database.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { createApp, type AppOptions } from "../src/app";
import { createDb } from "../src/db/index";
import { clientIp } from "../src/hono/middleware/rate-limit";
import { addTestRoutes } from "./helpers/test-routes";
import { bearer, mintToken } from "./helpers/auth";

const ID = "3f0b6c2e-8d1a-4f6b-9a51-2c7e9e0d4b11";
const PHOTO = "0b6c2e3f-8d1a-4f6b-9a51-2c7e9e0d4b11";

// These routes never query; the client exists only to satisfy createApp.
const unused = createDb(process.env.DATABASE_URL);
afterAll(() => unused.pool.end());

function makeApp(options: Partial<AppOptions> = {}) {
  return addTestRoutes(
    createApp({
      db: unused.db,
      apiRateLimit: { windowMs: 60_000, max: 1000 },
      loginRateLimit: { windowMs: 60_000, max: 1000 },
      corsAllowedOrigins: ["https://lwc.example.org"],
      ...options,
    }),
  );
}

const volunteer = bearer(mintToken("volunteer"));
const admin = bearer(mintToken("admin"));

const validThing = { name: "x", level: "no", value: 1.5 };

function post(app: ReturnType<typeof makeApp>, body: unknown, headers: Record<string, string> = volunteer) {
  return app.request("/v1/things", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

interface ErrorBody {
  error: { message: string; code: string; details?: Record<string, unknown>; requestId: string };
}

async function errorOf(res: Response): Promise<ErrorBody["error"]> {
  const body = (await res.json()) as ErrorBody;
  expect(body.error.requestId).toBe(res.headers.get("x-request-id"));
  return body.error;
}

let consoleError: MockInstance;
beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

describe("request id", () => {
  it("generates one when none is sent", async () => {
    const res = await makeApp().request("/health");
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("honours a safe client id and replaces an unsafe one", async () => {
    const app = makeApp();
    const safe = "client_req-1234";
    expect((await app.request("/health", { headers: { "X-Request-Id": safe } })).headers.get("x-request-id")).toBe(safe);
    for (const bad of ["short", "x".repeat(65), "has space 12345", "semi;colon12"]) {
      const res = await app.request("/health", { headers: { "X-Request-Id": bad } });
      expect(res.headers.get("x-request-id")).not.toBe(bad);
    }
  });

  it("is on error responses, matching the body", async () => {
    const app = makeApp();
    const res = await app.request("/v1/nope", { headers: { "X-Request-Id": "trace-abcdef12" } });
    expect(res.headers.get("x-request-id")).toBe("trace-abcdef12");
    expect((await errorOf(res)).requestId).toBe("trace-abcdef12");
  });
});

describe("security headers and CORS", () => {
  it("sends helmet-equivalent headers", async () => {
    const res = await makeApp().request("/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("strict-transport-security")).toContain("max-age=");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(res.headers.get("x-powered-by")).toBeNull();
  });

  it("reflects only allowlisted origins", async () => {
    const app = makeApp();
    const ok = await app.request("/health", { headers: { Origin: "https://lwc.example.org" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://lwc.example.org");
    const no = await app.request("/health", { headers: { Origin: "https://evil.example" } });
    expect(no.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers a preflight", async () => {
    const res = await makeApp().request("/v1/things", {
      method: "OPTIONS",
      headers: { Origin: "https://lwc.example.org", "Access-Control-Request-Method": "POST" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toBe("Content-Type,Authorization");
  });
});

describe("health, not found, server errors", () => {
  it("/health is public and not enveloped", async () => {
    const res = await makeApp().request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok" });
  });

  it("unknown route → 404 ROUTE_NOT_FOUND", async () => {
    const res = await makeApp().request("/v1/nope?x=1", { method: "PUT" });
    expect(res.status).toBe(404);
    const err = await errorOf(res);
    expect(err).toMatchObject({
      code: "ROUTE_NOT_FOUND",
      message: "The requested endpoint does not exist.",
      details: { method: "PUT", path: "/v1/nope" },
    });
  });

  it("an unexpected throw → generic 500, no details, redacted log", async () => {
    const res = await makeApp().request("/v1/boom");
    expect(res.status).toBe(500);
    const err = await errorOf(res);
    expect(err.code).toBe("INTERNAL_ERROR");
    expect(err.message).toBe("The request could not be completed. Quote the requestId when reporting this.");
    expect(err.details).toBeUndefined();
    const logged = consoleError.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain(err.requestId);
    expect(logged).not.toContain("hunter2");
  });
});

describe("jwtAuth", () => {
  const app = makeApp();
  const get = (headers: Record<string, string>) => app.request(`/v1/things/${ID}`, { headers });

  it("no header → guest, public GET works", async () => {
    expect((await get({})).status).toBe(200);
  });

  it.each([
    ["non-Bearer scheme", { Authorization: "Basic abc" }, "UNAUTHORIZED"],
    ["garbage token", bearer("not.a.jwt"), "TOKEN_INVALID"],
    ["wrong secret", bearer(mintToken("admin", { secret: "other-secret" })), "TOKEN_INVALID"],
    ["expired", bearer(mintToken("admin", { expiresIn: -10 })), "TOKEN_EXPIRED"],
    ["v2 roles[] claims", bearer(mintToken("admin", { claims: { role: undefined, roles: ["admin"] } })), "TOKEN_INVALID"],
    ["unknown role", bearer(mintToken("admin", { claims: { role: "guest" } })), "TOKEN_INVALID"],
  ])("%s → 401 %s with a flat message", async (_name, headers, code) => {
    const res = await get(headers);
    expect(res.status).toBe(401);
    const err = await errorOf(res);
    expect(err).toMatchObject({ code, message: "Unauthorized" });
    expect(err.details).toBeUndefined();
  });

  it("never logs the token", async () => {
    const token = mintToken("admin", { expiresIn: -10 });
    await get(bearer(token));
    const logged = consoleError.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("TOKEN_EXPIRED");
    expect(logged).not.toContain(token);
  });

  it("is skipped on /v1/auth/*, so a stale token can't block login", async () => {
    // No body: reaching the body check (415) proves the token wasn't checked (401).
    const res = await app.request("/v1/auth/login", { method: "POST", headers: bearer("stale") });
    expect(res.status).toBe(415);
  });
});

describe("requireRole", () => {
  const app = makeApp();

  it("guest → 401, even with an invalid body (401 beats 400)", async () => {
    const res = await post(app, { nope: true }, {});
    expect(res.status).toBe(401);
    expect((await errorOf(res)).code).toBe("UNAUTHORIZED");
  });

  it("volunteer on an admin route → 403, even with a bad id (403 beats 400)", async () => {
    const res = await app.request("/v1/things/not-a-uuid", { method: "DELETE", headers: volunteer });
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe("FORBIDDEN");
  });

  it("volunteer may create; admin may delete", async () => {
    const res = await post(app, validThing);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { id: "new", name: "x" }, message: "Created" });
    const del = await app.request(`/v1/things/${ID}`, { method: "DELETE", headers: admin });
    expect(del.status).toBe(204);
    expect(await del.text()).toBe("");
    expect(del.headers.get("x-request-id")).toBeTruthy();
  });

  it("admin passes a volunteer route", async () => {
    expect((await post(app, validThing, admin)).status).toBe(201);
  });
});

describe("validation → error codes", () => {
  const app = makeApp();

  it("bad path UUID → INVALID_ID 'Invalid id'", async () => {
    const res = await app.request("/v1/things/123");
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({
      code: "INVALID_ID",
      message: "Invalid id",
      details: { field: "id", expected: "UUID" },
    });
  });

  it("missing top-level field → MISSING_FIELD", async () => {
    const err = await errorOf(await post(app, { level: "no", value: 1 }));
    expect(err).toMatchObject({ code: "MISSING_FIELD", message: "name is required", details: { field: "name" } });
    expect(err.details!.errors).toContainEqual({ field: "name", message: "name must be a string" });
  });

  it("empty required string → MISSING_FIELD", async () => {
    const err = await errorOf(await post(app, { ...validThing, name: "" }));
    expect(err).toMatchObject({ code: "MISSING_FIELD", message: "name is required" });
  });

  it("empty body → MISSING_FIELD", async () => {
    const res = await post(app, {});
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe("MISSING_FIELD");
  });

  it.each([
    ["numeric string", { ...validThing, value: "1.5" }, "value", "value must be a number"],
    ["unknown property", { ...validThing, extra: 1 }, "extra", "extra is not an allowed field"],
    ["bad enum", { ...validThing, level: "maybe" }, "level", 'level must be one of: "no", "yes", "elevated"'],
    ["bad date", { ...validThing, sampled_on: "2026-13-01" }, "sampled_on", "sampled_on must be a date (YYYY-MM-DD)"],
    ["instant without offset", { ...validThing, sampled_at: "2026-07-14T10:00:00" }, "sampled_at", "sampled_at must be an ISO-8601 date-time with an offset"],
    ["too many photos", { ...validThing, photos: Array(11).fill(PHOTO) }, "photos", "photos must be at most 10 items"],
    ["nested unknown property", { ...validThing, nested: { depth: 1, x: 2 } }, "nested.x", "nested.x is not an allowed field"],
    ["nested wrong type", { ...validThing, nested: { depth: "1" } }, "nested.depth", "nested.depth must be a number"],
    ["array body", [validThing], "body", "body must be an object"],
  ])("%s → INVALID_FIELD", async (_name, body, field, message) => {
    const res = await post(app, body);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: "INVALID_FIELD", message, details: { field } });
  });

  it("a bad UUID inside the body → INVALID_ID naming the element", async () => {
    const err = await errorOf(await post(app, { ...validThing, photos: [PHOTO, "nope"] }));
    expect(err).toMatchObject({
      code: "INVALID_ID",
      message: "photos.1 must be a UUID",
      details: { field: "photos.1", expected: "UUID" },
    });
  });

  it("malformed JSON → MALFORMED_JSON", async () => {
    const res = await post(app, '{"name": ');
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: "MALFORMED_JSON", message: "The request body is not valid JSON." });
  });

  it("wrong content type → 415 UNSUPPORTED_MEDIA_TYPE", async () => {
    const res = await app.request("/v1/things", {
      method: "POST",
      headers: { "Content-Type": "text/plain", ...volunteer },
      body: "name=x",
    });
    expect(res.status).toBe(415);
    expect((await errorOf(res)).code).toBe("UNSUPPORTED_MEDIA_TYPE");
  });

  it("no body and no content type → 415, after the role check", async () => {
    const res = await app.request("/v1/things", { method: "POST", headers: volunteer });
    expect(res.status).toBe(415);
    expect((await errorOf(res)).code).toBe("UNSUPPORTED_MEDIA_TYPE");
    expect((await app.request("/v1/things", { method: "POST" })).status).toBe(401);
  });

  it("an empty cursor → 400 INVALID_FIELD", async () => {
    const res = await app.request("/v1/things?cursor=");
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: "INVALID_FIELD", details: { field: "query.cursor" } });
  });

  it("body over the limit → 413 PAYLOAD_TOO_LARGE", async () => {
    const res = await post(app, { ...validThing, name: "x".repeat(1024 * 1024 + 1) });
    expect(res.status).toBe(413);
    expect(await errorOf(res)).toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
      message: "The request body is larger than the 1MB limit.",
    });
  });

  it.each([
    ["has_scum=yes", "query.has_scum"],
    ["limit=0", "query.limit"],
    ["limit=1001", "query.limit"],
    ["limit=abc", "query.limit"],
    ["limit=1.5", "query.limit"],
  ])("?%s → INVALID_FIELD %s", async (qs, field) => {
    const res = await app.request(`/v1/things?${qs}`);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: "INVALID_FIELD", details: { field } });
  });

  it("query coercion: limit default, has_scum boolean, list meta", async () => {
    const res = await app.request("/v1/things?has_scum=true&_=123");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: [{ id: "a", name: "true" }],
      meta: { count: 1, next_cursor: null, limit: 100 },
    });
  });
});

describe("rate limits", () => {
  it("/v1 → 429 RATE_LIMITED with RateLimit headers", async () => {
    const app = makeApp({ apiRateLimit: { windowMs: 60_000, max: 2 } });
    for (let i = 0; i < 2; i++) expect((await app.request(`/v1/things/${ID}`)).status).toBe(200);
    const res = await app.request(`/v1/things/${ID}`);
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toMatchObject({ code: "RATE_LIMITED", message: "Too many requests" });
    expect(res.headers.get("ratelimit-limit")).toBe("2");
  });

  it("login has its own bucket, separate from /v1", async () => {
    const app = makeApp({
      apiRateLimit: { windowMs: 60_000, max: 1 },
      loginRateLimit: { windowMs: 60_000, max: 2 },
    });
    // No body, so each attempt stops at the body check (415) without touching the DB.
    const login = () => app.request("/v1/auth/login", { method: "POST" });
    expect((await login()).status).toBe(415);
    expect((await login()).status).toBe(415);
    expect((await login()).status).toBe(429);
    // Login attempts didn't use the /v1 allowance.
    expect((await app.request(`/v1/things/${ID}`)).status).toBe(200);
    expect((await app.request(`/v1/things/${ID}`)).status).toBe(429);
  });

  it("/health is never limited", async () => {
    const app = makeApp({ apiRateLimit: { windowMs: 60_000, max: 1 } });
    for (let i = 0; i < 3; i++) expect((await app.request("/health")).status).toBe(200);
  });

  it("TRUST_PROXY=0 ignores X-Forwarded-For; 1 trusts the last hop", async () => {
    const spoof = (app: ReturnType<typeof makeApp>, ip: string) =>
      app.request(`/v1/things/${ID}`, { headers: { "X-Forwarded-For": ip } });

    const direct = makeApp({ apiRateLimit: { windowMs: 60_000, max: 1 }, trustProxy: 0 });
    expect((await spoof(direct, "1.1.1.1")).status).toBe(200);
    expect((await spoof(direct, "2.2.2.2")).status).toBe(429);

    const proxied = makeApp({ apiRateLimit: { windowMs: 60_000, max: 1 }, trustProxy: 1 });
    expect((await spoof(proxied, "1.1.1.1")).status).toBe(200);
    expect((await spoof(proxied, "2.2.2.2")).status).toBe(200);
    expect((await spoof(proxied, "9.9.9.9, 1.1.1.1")).status).toBe(429);
  });
});

describe("clientIp", () => {
  const ctx = (xff?: string) =>
    ({ req: { header: (n: string) => (n === "x-forwarded-for" ? xff : undefined) }, env: {} }) as never;

  it("follows Express trust-proxy hop semantics", () => {
    expect(clientIp(ctx("1.1.1.1, 2.2.2.2"), 0)).toBe("unknown");
    expect(clientIp(ctx("1.1.1.1, 2.2.2.2"), 1)).toBe("2.2.2.2");
    expect(clientIp(ctx("1.1.1.1, 2.2.2.2"), 2)).toBe("1.1.1.1");
    expect(clientIp(ctx("1.1.1.1, 2.2.2.2"), 5)).toBe("1.1.1.1");
    expect(clientIp(ctx(undefined), 1)).toBe("unknown");
  });
});

describe("generated spec", () => {
  const doc = makeApp().getOpenAPI31Document({
    openapi: "3.1.0",
    info: { title: "test", version: "0" },
  });
  const paths = doc.paths as Record<string, Record<string, Record<string, unknown>>>;

  it("writes x-required-role and bearer security from the route's role", () => {
    expect(paths["/v1/things"]!.post!["x-required-role"]).toBe("volunteer");
    expect(paths["/v1/things/{id}"]!.delete!["x-required-role"]).toBe("admin");
    expect(paths["/v1/things"]!.post!.security).toEqual([{ bearerAuth: [] }]);
    expect(paths["/v1/things/{id}"]!.get!["x-required-role"]).toBeUndefined();
    expect(doc.components?.securitySchemes?.bearerAuth).toMatchObject({ scheme: "bearer" });
  });

  it("adds the standard error responses", () => {
    const post = paths["/v1/things"]!.post!.responses as Record<string, unknown>;
    expect(Object.keys(post).sort()).toEqual(["201", "400", "401", "403", "413", "415", "429", "500"]);
    const get = paths["/v1/things/{id}"]!.get!.responses as Record<string, unknown>;
    // Public, but a bad token is still a 401.
    expect(Object.keys(get).sort()).toEqual(["200", "400", "401", "429", "500"]);
  });

  it("documents the query parameters as strings/integers, not transforms", () => {
    const params = paths["/v1/things"]!.get!.parameters as Array<{ name: string; schema: Record<string, unknown> }>;
    const byName = Object.fromEntries(params.map((p) => [p.name, p.schema]));
    expect(byName.has_scum).toMatchObject({ type: "string", enum: ["true", "false"] });
    expect(byName.limit).toMatchObject({ type: "integer", minimum: 1, maximum: 1000, default: 100 });
    expect(byName.cursor).toMatchObject({ type: "string" });
  });

  it("registers the shared components", () => {
    expect(Object.keys(doc.components?.schemas ?? {})).toEqual(
      expect.arrayContaining(["ErrorEnvelope", "ErrorCode", "ListMeta", "Thing"]),
    );
  });
});
