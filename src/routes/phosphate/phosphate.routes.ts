import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../hono/env";
import { created, list, noContent, ok } from "../../hono/respond";
import { NotFoundError } from "../../http/api.error";
import { ErrorCodes } from "../../http/error.codes";
import { defineRoute } from "../../http/route";
import { errorEnvelope, idParam } from "../../schemas/common";
import {
  listPhosphateQuery,
  phosphateCreate,
  phosphateList,
  phosphateRecordEnvelope,
  phosphateUpdate,
} from "./phosphate.schemas";
import { createRecord, deleteRecord, listRecords, updateRecord } from "./phosphate.service";

const tags = ["Phosphate"];
const json = <T>(schema: T) => ({ "application/json": { schema } });

const recordNotFound = () =>
  new NotFoundError("Record not found", { code: ErrorCodes.PHOSPHATE_RECORD_NOT_FOUND });
const notFoundResponse = { description: "PHOSPHATE_RECORD_NOT_FOUND", content: json(errorEnvelope) };
const locationNote =
  "An unknown `location_id` is `400 PHOSPHATE_LOCATION_UNKNOWN`; an unknown `photos` id is " +
  "`400 INVALID_FIELD`.";

export const listPhosphate = defineRoute({
  method: "get",
  path: "/v1/phosphate-records",
  tags,
  operationId: "listPhosphateRecords",
  summary: "List phosphate records",
  description:
    "Public. Newest first by `measured_at`, each with its `location` joined in. Paginated: " +
    "follow `meta.next_cursor` until it is null.",
  security: [{}, { bearerAuth: [] }],
  request: { query: listPhosphateQuery },
  responses: { 200: { description: "A page of records.", content: json(phosphateList) } },
});

export const createPhosphate = defineRoute({
  method: "post",
  path: "/v1/phosphate-records",
  role: "volunteer",
  tags,
  operationId: "createPhosphateRecord",
  summary: "Create a phosphate record",
  description: `${locationNote} \`meta.id\` is the new record id.`,
  request: { body: { required: true, content: json(phosphateCreate) } },
  responses: { 201: { description: "Created.", content: json(phosphateRecordEnvelope) } },
});

export const updatePhosphate = defineRoute({
  method: "patch",
  path: "/v1/phosphate-records/{id}",
  role: "admin",
  tags,
  operationId: "updatePhosphateRecord",
  summary: "Update a phosphate record",
  description: `Partial update. ${locationNote}`,
  request: { params: idParam, body: { required: true, content: json(phosphateUpdate) } },
  responses: {
    200: { description: "Updated.", content: json(phosphateRecordEnvelope) },
    404: notFoundResponse,
  },
});

export const deletePhosphate = defineRoute({
  method: "delete",
  path: "/v1/phosphate-records/{id}",
  role: "admin",
  tags,
  operationId: "deletePhosphateRecord",
  summary: "Delete a phosphate record",
  request: { params: idParam },
  responses: { 204: { description: "Deleted." }, 404: notFoundResponse },
});

export function registerPhosphateRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listPhosphate, async (c) => {
    const { limit, cursor } = c.req.valid("query");
    const { rows, next_cursor } = await listRecords(c.var.db, { limit, cursor });
    return list(c, rows, { next_cursor }, "Retrieved phosphate data.");
  });

  app.openapi(createPhosphate, async (c) => {
    const record = await createRecord(c.var.db, c.req.valid("json"));
    return created(c, record, "Phosphate record created.", { id: record.id });
  });

  app.openapi(updatePhosphate, async (c) => {
    const { id } = c.req.valid("param");
    const record = await updateRecord(c.var.db, id, c.req.valid("json"));
    if (!record) throw recordNotFound();
    return ok(c, record, "Phosphate record updated.", { id });
  });

  app.openapi(deletePhosphate, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await deleteRecord(c.var.db, id))) throw recordNotFound();
    return noContent(c);
  });
}
