import { OpenAPIHono } from "@hono/zod-openapi";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import type { Db } from "./db/index";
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
import { readSpec } from "./openapi/spec";
import { registerAuthRoutes } from "./routes/auth/auth.routes";
import { docsCsp, registerMetaRoutes } from "./routes/meta/meta.routes";
import { registerPhosphateRoutes } from "./routes/phosphate/phosphate.routes";
import { registerPmnRoutes } from "./routes/pmn/pmn.routes";
import { registerUploadRoutes } from "./routes/uploads/uploads.routes";
import { registerUserRoutes } from "./routes/users/users.routes";
import { s3Storage, type Storage } from "./storage";

export interface AppOptions {
  /** The Drizzle client: src/db/index's shared one in production, one per test DB in tests. */
  db: Db;
  /** Presigned S3 URLs. Defaults to s3Storage() (needs AWS_REGION, S3_BUCKET_NAME); tests pass a stub. */
  storage?: Storage;
  /** Defaults from env; tests pass their own so files don't share counters. */
  apiRateLimit?: RateLimitConfig;
  loginRateLimit?: RateLimitConfig;
  trustProxy?: number;
  corsAllowedOrigins?: string[];
  /**
   * What GET /openapi.yaml serves. Defaults to the committed openapi.yaml, read now,
   * so a missing file fails at boot. scripts/emit-openapi.ts passes "" (it is about
   * to write that file).
   */
  openapiYaml?: string;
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
 *   secureHeaders    helmet's defaults, CSP included (/docs replaces the CSP)
 *   cors             allowlist from CORS_ALLOWED_ORIGINS
 *   Meta routes      GET /, /health, /openapi.yaml, /docs: public, no limit,
 *                    not enveloped
 *   /v1/auth/login   login limiter (10 per 15 min, hardcoded), no JWT
 *   /v1/*            API limiter (RATE_LIMIT_*) → jwtAuth (both skip /v1/auth/*)
 *   /v1/*            bodyLimit → 413 PAYLOAD_TOO_LARGE
 *   routes           defineRoute: requireRole → Zod validation → handler
 *   notFound/onError the JSON envelope for everything else
 */
export function createApp(options: AppOptions) {
  const trustHops = options.trustProxy ?? TRUST_PROXY;
  const { db } = options;
  const storage = options.storage ?? s3Storage();
  const app = new OpenAPIHono<AppEnv>({ defaultHook: validationHook });

  app.use("*", requestId);
  app.use("*", async (c, next) => {
    c.set("db", db);
    c.set("storage", storage);
    await next();
  });
  // Before secureHeaders, so its CSP is the one that goes out on /docs.
  app.use("/docs", docsCsp);
  app.use("*", secureHeaders({ contentSecurityPolicy: CSP }));
  app.use(
    "*",
    cors({
      origin: options.corsAllowedOrigins ?? originsFromEnv(),
      allowHeaders: ["Content-Type", "Authorization"],
      allowMethods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"],
    }),
  );

  registerMetaRoutes(app, options.openapiYaml ?? readSpec());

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

  registerAuthRoutes(app);
  registerPmnRoutes(app);
  registerPhosphateRoutes(app);
  registerUploadRoutes(app);
  registerUserRoutes(app);

  app.notFound(notFound);
  app.onError(onError);
  return app;
}

export type App = ReturnType<typeof createApp>;
