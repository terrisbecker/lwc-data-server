import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { sslConfig } from "../src/db/index";
import { rootCause } from "../src/db/errors";

describe("sslConfig", () => {
  it("disables TLS only when DATABASE_SSL=false", () => {
    expect(sslConfig({ DATABASE_SSL: "false" })).toBe(false);
  });

  it("fails closed when TLS is on and no CA bundle is configured", () => {
    expect(() => sslConfig({})).toThrow(/DATABASE_SSL_CA is not set/);
    expect(() => sslConfig({ DATABASE_SSL: "true" })).toThrow(/DATABASE_SSL_CA is not set/);
  });

  it("verifies the server certificate against the CA bundle", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lwc-ca-"));
    const ca = path.join(dir, "ca.pem");
    writeFileSync(ca, "-----BEGIN CERTIFICATE-----\nfake\n-----END CERTIFICATE-----\n");
    expect(sslConfig({ DATABASE_SSL_CA: ca })).toEqual({
      ca: "-----BEGIN CERTIFICATE-----\nfake\n-----END CERTIFICATE-----\n",
      rejectUnauthorized: true,
    });
  });
});

describe("rootCause", () => {
  it("unwraps nested causes to the driver error", () => {
    const pg = new Error("v3: unmapped cyanobacteria values");
    const wrapped = Object.assign(new Error("Failed query: ..."), { cause: pg });
    expect(rootCause(wrapped)).toBe(pg);
    expect(rootCause("plain")).toBe("plain");
  });
});
