/**
 * The Meta routes (/, /openapi.yaml, /docs; /health is in http-infra.test.ts) and
 * the committed spec's freshness.
 */
import { readFileSync } from "fs";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { createApp } from "../src/app";
import { createDb } from "../src/db/index";
import { openapiDocument } from "../src/openapi/document";
import { readSpec, SPEC_PATH } from "../src/openapi/spec";
import { version } from "../package.json";
import { stubStorage } from "./helpers/storage";

// No query runs here; the pool never connects.
const { db, pool } = createDb("postgres://meta@127.0.0.1:1/none");
afterAll(() => pool.end());

const app = createApp({ db, storage: stubStorage() });
const committed = readFileSync(SPEC_PATH, "utf8");

describe("GET /", () => {
  it("is plain text for curl, with v3 examples and the version", async () => {
    const res = await app.request("/", { headers: { Accept: "*/*" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(res.headers.get("vary")).toMatch(/Accept/);
    const body = await res.text();
    expect(body).toContain(`Data API v${version}`);
    expect(body).toContain("curl https://api.lacamaswatershed.org/v1/pmn-records");
    expect(body).not.toContain("/api/");
    expect(body).not.toContain("<a ");
  });

  it("is HTML with links for a browser", async () => {
    const res = await app.request("/", { headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await res.text()).toContain('<a href="https://api.lacamaswatershed.org/docs">');
  });
});

describe("GET /openapi.yaml", () => {
  it("serves the committed file as YAML", async () => {
    const res = await app.request("/openapi.yaml");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/yaml/);
    expect(await res.text()).toBe(committed);
  });

  it("the committed file matches the code (run `npm run openapi:emit` if not)", () => {
    const fresh = JSON.parse(JSON.stringify(openapiDocument(app)));
    expect(parse(committed)).toEqual(fresh);
  });

  it("is version 3.0.0 under /v1, with no v2 paths left", () => {
    const doc = parse(committed);
    expect(doc.info.version).toBe(version);
    expect(version).toBe("3.0.0");
    const paths = Object.keys(doc.paths);
    expect(paths.filter((p) => !["/", "/health", "/openapi.yaml", "/docs"].includes(p)).every((p) => p.startsWith("/v1/"))).toBe(true);
    expect(paths.some((p) => p.startsWith("/api") || p.startsWith("/auth"))).toBe(false);
  });
});

describe("GET /docs", () => {
  it("serves Redoc with its own CSP; other pages keep the strict one", async () => {
    const docs = await app.request("/docs");
    expect(docs.status).toBe(200);
    expect(await docs.text()).toContain('<redoc spec-url="/openapi.yaml">');
    const csp = docs.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self' https://cdn.jsdelivr.net");
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).not.toContain("upgrade-insecure-requests");

    const home = await app.request("/");
    expect(home.headers.get("content-security-policy")).toContain("script-src 'self';");
    expect(home.headers.get("content-security-policy")).not.toContain("cdn.jsdelivr.net");
  });
});

describe("boot", () => {
  // createApp reads the spec through readSpec() when it isn't given one (the
  // GET /openapi.yaml test above shows it serving the committed file).
  it("a missing openapi.yaml throws", () => {
    expect(() => readSpec("/nonexistent/openapi.yaml")).toThrow(/ENOENT/);
  });
});
