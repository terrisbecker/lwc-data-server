import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../../hono/env";
import { home } from "./home";

/**
 * The Meta routes: front page, health probe, the contract and its Redoc page.
 * Public, not rate limited, not enveloped. Declared with createRoute rather than
 * defineRoute so the spec doesn't list the envelope's 4xx/5xx for them.
 */

// Pinned exact version plus SRI, so a compromised or republished CDN file can't run
// on this origin. To upgrade: bump the version and recompute the hash with
//   curl -s <url> | openssl dgst -sha384 -binary | openssl base64 -A
const REDOC_URL = "https://cdn.jsdelivr.net/npm/redoc@2.5.4/bundles/redoc.standalone.js";
const REDOC_SRI = "sha384-w447zOpYfw/1Tv/5AK9NfHTlQIqE3RVR6KY62jCyy9zNDgO64cMwGGP1Fj0zJVf5";

const DOCS_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>LWC Data API docs</title>
<style>body { margin: 0; }</style>
</head>
<body>
<redoc spec-url="/openapi.yaml"></redoc>
<script src="${REDOC_URL}" integrity="${REDOC_SRI}" crossorigin="anonymous"></script>
</body>
</html>
`;

// Redoc needs the CDN script, a blob: worker for search, inline styles and Google
// Fonts. No upgrade-insecure-requests: it would rewrite the /openapi.yaml fetch to
// https on a plain-http local server (production is https behind nginx anyway).
const DOCS_CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdn.jsdelivr.net",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join("; ");

/**
 * Replaces the global CSP on /docs. secureHeaders writes its headers after the
 * handler returns, so this must be registered before it (createApp does): its own
 * post-handler code then runs last and wins.
 */
export const docsCsp = createMiddleware<AppEnv>(async (c, next) => {
  await next();
  c.res.headers.set("Content-Security-Policy", DOCS_CSP);
});

const tags = ["Meta"];

const getHome = createRoute({
  method: "get",
  path: "/",
  tags,
  operationId: "getHome",
  summary: "Front page",
  description: "ASCII banner for terminals, HTML for browsers (`Accept: text/html`). Not enveloped.",
  security: [],
  responses: {
    200: {
      description: "The front page.",
      content: { "text/plain": { schema: z.string() }, "text/html": { schema: z.string() } },
    },
  },
});

const getHealth = createRoute({
  method: "get",
  path: "/health",
  tags,
  operationId: "getHealth",
  summary: "Health probe",
  description: "For the load balancer and the container HEALTHCHECK. No auth, no rate limit, not enveloped.",
  security: [],
  responses: {
    200: {
      description: "The process is up.",
      content: {
        "application/json": {
          schema: z
            .object({ status: z.literal("ok"), uptime: z.number(), timestamp: z.iso.datetime() })
            .openapi("Health"),
        },
      },
    },
  },
});

const getSpec = createRoute({
  method: "get",
  path: "/openapi.yaml",
  tags,
  operationId: "getOpenApiSpec",
  summary: "This contract",
  security: [],
  responses: {
    200: { description: "The OpenAPI 3.1 document.", content: { "application/yaml": { schema: z.string() } } },
  },
});

const getDocs = createRoute({
  method: "get",
  path: "/docs",
  tags,
  operationId: "getDocs",
  summary: "API reference",
  description: "Redoc, rendering `/openapi.yaml`.",
  security: [],
  responses: { 200: { description: "The docs page.", content: { "text/html": { schema: z.string() } } } },
});

export function registerMetaRoutes(app: OpenAPIHono<AppEnv>, openapiYaml: string): void {
  app.openapi(getHome, (c) => home(c) as never);
  app.openapi(getHealth, (c) =>
    c.json({ status: "ok" as const, uptime: process.uptime(), timestamp: new Date().toISOString() }, 200),
  );
  app.openapi(getSpec, (c) => c.body(openapiYaml, 200, { "Content-Type": "application/yaml; charset=utf-8" }) as never);
  app.openapi(getDocs, (c) => c.html(DOCS_HTML) as never);
}
