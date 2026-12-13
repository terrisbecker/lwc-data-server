/**
 * Routes that exist only in tests, to exercise the shared v3 infrastructure
 * (defineRoute, validation mapping, responders) before any feature is ported.
 */
import { z } from "@hono/zod-openapi";
import type { App } from "../../src/app";
import { defineRoute } from "../../src/http/route";
import { paginationQuery } from "../../src/http/pagination";
import { created, list, noContent, ok } from "../../src/hono/respond";
import {
  boolQuery,
  dateOnly,
  decimal,
  envelope,
  idParam,
  instant,
  listEnvelope,
  uuidArray,
} from "../../src/schemas/common";

const thing = z.object({ id: z.string(), name: z.string() }).openapi("Thing");

const newThing = z.strictObject({
  name: z.string().min(1),
  level: z.enum(["no", "yes", "elevated"]),
  value: decimal,
  photos: uuidArray.optional(),
  sampled_on: dateOnly.optional(),
  sampled_at: instant.optional(),
  nested: z.strictObject({ depth: decimal }).optional(),
});

export const listThings = defineRoute({
  method: "get",
  path: "/v1/things",
  request: { query: paginationQuery.extend({ has_scum: boolQuery.optional() }) },
  responses: {
    200: { description: "A page", content: { "application/json": { schema: listEnvelope(thing) } } },
  },
});

export const getThing = defineRoute({
  method: "get",
  path: "/v1/things/{id}",
  request: { params: idParam },
  responses: {
    200: { description: "One", content: { "application/json": { schema: envelope(thing) } } },
  },
});

export const createThing = defineRoute({
  method: "post",
  path: "/v1/things",
  role: "volunteer",
  request: { body: { required: true, content: { "application/json": { schema: newThing } } } },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: envelope(thing) } } },
  },
});

export const deleteThing = defineRoute({
  method: "delete",
  path: "/v1/things/{id}",
  role: "admin",
  request: { params: idParam },
  responses: { 204: { description: "Deleted" } },
});

export function addTestRoutes(app: App): App {
  app.openapi(listThings, (c) => {
    const q = c.req.valid("query");
    return list(c, [{ id: "a", name: String(q.has_scum) }], { next_cursor: null }, undefined, {
      limit: q.limit,
    });
  });
  app.openapi(getThing, (c) => ok(c, { id: c.req.valid("param").id, name: "thing" }));
  app.openapi(createThing, (c) => {
    const body = c.req.valid("json");
    return created(c, { id: "new", name: body.name }, "Created");
  });
  app.openapi(deleteThing, (c) => noContent(c));

  // Not in the spec: an unexpected failure, and a stand-in login route.
  app.get("/v1/boom", () => {
    throw new Error("connect failed: postgres://lwc:hunter2@db/lwc password=hunter2");
  });
  app.post("/v1/auth/login", (c) => c.json({ data: { token: "t" } }));
  return app;
}
