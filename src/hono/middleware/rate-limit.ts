import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { rateLimiter } from "hono-rate-limiter";
import { TooManyRequestsError } from "../../http/api.error";
import type { AppEnv } from "../env";
import { fail } from "../respond";

export interface RateLimitConfig {
  windowMs: number;
  max: number;
}

/** The /v1 limit, from RATE_LIMIT_WINDOW_MS / RATE_LIMIT_MAX (default 100 per 15 min). */
export const API_RATE_LIMIT: RateLimitConfig = {
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_MAX) || 100,
};

/** The login limit: hardcoded, ignores the env overrides. Caps brute-force attempts. */
export const LOGIN_RATE_LIMIT: RateLimitConfig = { windowMs: 15 * 60 * 1000, max: 10 };

/** Proxy hops to trust for the client IP, from TRUST_PROXY (default 0). */
export const TRUST_PROXY = Number(process.env.TRUST_PROXY) || 0;

function socketAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    // No Node socket (app.request() in tests).
    return undefined;
  }
}

/**
 * The client IP, with Express's `trust proxy = N` semantics: walk the chain
 * [socket, X-Forwarded-For right to left] and take entry N, or the furthest one
 * when the chain is shorter. With 0 hops X-Forwarded-For is ignored entirely, so a
 * client can't spoof it to get a fresh bucket.
 */
export function clientIp(c: Context, trustHops: number): string {
  const forwarded = (c.req.header("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .reverse();
  const chain = [socketAddress(c) ?? "unknown", ...forwarded];
  return chain[Math.min(trustHops, chain.length - 1)]!;
}

/**
 * An in-memory, per-IP limiter (one instance only; several instances would need a
 * shared store). Sends the draft-6 `RateLimit-*` headers and the standard 429
 * envelope. Each call makes its own store, so separate limiters never share counts.
 */
export function createRateLimiter(
  config: RateLimitConfig,
  options: { trustHops: number; skip?: (c: Context<AppEnv>) => boolean },
) {
  return rateLimiter<AppEnv>({
    windowMs: config.windowMs,
    limit: config.max,
    standardHeaders: "draft-6",
    keyGenerator: (c) => clientIp(c, options.trustHops),
    skip: options.skip ?? (() => false),
    handler: (c) => fail(c, new TooManyRequestsError("Too many requests")),
  });
}
