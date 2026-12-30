import { version } from "../../package.json";
import type { App } from "../app";

/** The public base URL: `servers[0]` in the spec, and the front page's examples. */
export const PUBLIC_BASE_URL = "https://api.lacamaswatershed.org";

const DESCRIPTION = `The contract for the Lacamas Watershed Council data API, generated from the
route definitions in the code (\`npm run openapi:emit\`). Requests that don't match
it are rejected with \`400\`. What changed from v2: CHANGELOG-v3.md.

**Envelope.** Success bodies are \`{ data, message?, meta? }\`. Error bodies are
\`{ error: { message, code, details?, requestId } }\`. Branch on \`error.code\`,
never on the message text. \`GET /\`, \`GET /health\`, \`GET /openapi.yaml\` and
\`GET /docs\` are the only responses outside the envelope.

**Rate limits.** \`/v1\` allows 100 requests per 15 minutes per IP, and
\`POST /v1/auth/login\` allows 10. Both return \`429 RATE_LIMITED\` with the
\`RateLimit-Limit\`, \`RateLimit-Remaining\` and \`RateLimit-Reset\` headers.

**Pagination.** Lists take \`?limit\` (1–1000, default 100) and \`?cursor\`, and return
\`meta.next_cursor\`: pass it back as \`?cursor\` until it is \`null\`.

**Numbers and dates.** Decimals are JSON numbers. Dates with no time are
\`"YYYY-MM-DD"\`; instants are ISO-8601 in UTC (\`2026-07-14T17:30:00.000Z\`), and
instants you send must carry an offset.

**Auth.** Reads are open to guests. Send \`Authorization: Bearer <token>\` from
\`POST /v1/auth/login\` for writes. A token that is present but invalid or expired is
always a \`401\`, even on a public route; it is never downgraded to guest. The
\`x-required-role\` field on each operation names the minimum role
(\`volunteer\` < \`admin\`).`;

const CONFIG = {
  openapi: "3.1.0",
  info: {
    title: "LWC Data API",
    version,
    summary: "Lacamas Watershed Council field and lab data.",
    description: DESCRIPTION,
    license: { name: "MIT", identifier: "MIT" },
  },
  servers: [{ url: PUBLIC_BASE_URL, description: "Production" }],
  tags: [
    { name: "Meta", description: "Front page, health probe and this contract. Not enveloped." },
    { name: "Auth", description: "Exchange credentials for a JWT." },
    { name: "PMN", description: "Phytoplankton monitoring network (PMN) field records and scum photos." },
    { name: "Phosphate", description: "Lab phosphate results with the sampling location joined in." },
    { name: "Uploads", description: "Presigned S3 uploads for record photos." },
    { name: "Users", description: "User administration." },
  ],
} as const;

/** The OpenAPI 3.1 document for an app: what `npm run openapi:emit` writes. */
export function openapiDocument(app: App) {
  // The config literal is narrower than the parameter type; copy to widen it.
  return app.getOpenAPI31Document(JSON.parse(JSON.stringify(CONFIG)));
}
