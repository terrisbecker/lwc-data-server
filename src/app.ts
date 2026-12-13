import { OpenAPIHono } from "@hono/zod-openapi";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import type { AppEnv } from "./hono/env";
import { notFound, onError } from "./hono/errors";
import { bodyLimit } from "./hono/middleware/body-limit";
import { jwtAuth } from "./hono/middleware/jwt-auth";
import {
  API_RATE_LIMIT,
  LOGIN_RATE_LIMIT,
  TRUST_PROXY,
  createRateLimiter,
  type RateLimitConfig,
} from "./hono/middleware/rate-limit";
import { requestId } from "./hono/middleware/request-id";
import { validationHook } from "./hono/validation";

export interface AppOptions {
  /** Defaults from env; tests pass their own so files don't share counters. */
  apiRateLimit?: RateLimitConfig;
  loginRateLimit?: RateLimitConfig;
  trustProxy?: number;
  corsAllowedOrigins?: string[];
}

/** CORS_ALLOWED_ORIGINS, comma-separated. Unset → no cross-origin access. */
function originsFromEnv(): string[] {
  return (process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

/** Auth routes have their own limiter and take no bearer token. */
const isAuthPath = (path: string) => path === "/v1/auth" || path.startsWith("/v1/auth/");

// helmet's default CSP, so v3 sends the same policy v2 did. /docs overrides it.
const CSP = {
  defaultSrc: ["'self'"],
  baseUri: ["'self'"],
  fontSrc: ["'self'", "https:", "data:"],
  formAction: ["'self'"],
  frameAncestors: ["'self'"],
  imgSrc: ["'self'", "data:"],
  objectSrc: ["'none'"],
  scriptSrc: ["'self'"],
  scriptSrcAttr: ["'none'"],
  styleSrc: ["'self'", "https:", "'unsafe-inline'"],
  upgradeInsecureRequests: [],
};

/**
 * The v3 app. Middleware order:
 *
 *   requestId        first: every later failure carries an X-Request-Id
 *   secureHeaders    helmet's defaults, CSP included
 *   cors             allowlist from CORS_ALLOWED_ORIGINS
 *   GET /health      public, no limit, not enveloped (load-balancer probe)
 *   /v1/auth/login   login limiter (10 per 15 min, hardcoded), no JWT
 *   /v1/*            API limiter (RATE_LIMIT_*) → jwtAuth (both skip /v1/auth/*)
 *   /v1/*            bodyLimit → 413 PAYLOAD_TOO_LARGE
 *   routes           defineRoute: requireRole → Zod validation → handler
 *   notFound/onError the JSON envelope for everything else
 *
 * Feature routes are added in step 3c.
 */
export function createApp(options: AppOptions = {}) {
  const trustHops = options.trustProxy ?? TRUST_PROXY;
  const app = new OpenAPIHono<AppEnv>({ defaultHook: validationHook });

  app.use("*", requestId);
  app.use("*", secureHeaders({ contentSecurityPolicy: CSP }));
  app.use(
    "*",
    cors({
      origin: options.corsAllowedOrigins ?? originsFromEnv(),
      allowHeaders: ["Content-Type", "Authorization"],
      allowMethods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"],
    }),
  );

  app.get("/health", (c) =>
    c.json({ status: "ok", uptime: process.uptime(), timestamp: new Date().toISOString() }),
  );

  app.use(
    "/v1/auth/login",
    createRateLimiter(options.loginRateLimit ?? LOGIN_RATE_LIMIT, { trustHops }),
  );
  app.use(
    "/v1/*",
    createRateLimiter(options.apiRateLimit ?? API_RATE_LIMIT, {
      trustHops,
      skip: (c) => isAuthPath(c.req.path),
    }),
  );
  app.use("/v1/*", async (c, next) => (isAuthPath(c.req.path) ? next() : jwtAuth(c, next)));
  app.use("/v1/*", bodyLimit);

  app.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
  });

  app.notFound(notFound);
  app.onError(onError);
  return app;
}

export type App = ReturnType<typeof createApp>;
