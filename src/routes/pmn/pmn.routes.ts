import { z, type OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../hono/env";
import { created, list, noContent, ok } from "../../hono/respond";
import { NotFoundError } from "../../http/api.error";
import { ErrorCodes } from "../../http/error.codes";
import { defineRoute } from "../../http/route";
import { envelope, errorEnvelope, idParam } from "../../schemas/common";
import { GET_EXPIRY_SECONDS } from "../../storage";
import { presignedGet } from "../uploads/uploads.schemas";
import { listPmnQuery, pmnInput, pmnList, pmnRecordEnvelope } from "./pmn.schemas";
import { createRecord, deleteRecord, getPublicScumPhotoUrl, listRecords, updateRecord } from "./pmn.service";

const tags = ["PMN"];
const json = <T>(schema: T) => ({ "application/json": { schema } });
const body = { required: true, content: json(pmnInput) };

const recordNotFound = () => new NotFoundError("Record not found", { code: ErrorCodes.PMN_RECORD_NOT_FOUND });
const notFoundResponse = { description: "PMN_RECORD_NOT_FOUND", content: json(errorEnvelope) };

export const listPmn = defineRoute({
  method: "get",
  path: "/v1/pmn-records",
  tags,
  operationId: "listPmnRecords",
  summary: "List PMN records",
  description:
    "Public. Newest first by `sampled_on`, undated records last. Paginated: follow " +
    "`meta.next_cursor` until it is null. `meta.filters` echoes `has_scum` when given.",
  security: [{}, { bearerAuth: [] }],
  request: { query: listPmnQuery },
  responses: { 200: { description: "A page of records.", content: json(pmnList) } },
});

export const createPmn = defineRoute({
  method: "post",
  path: "/v1/pmn-records",
  role: "volunteer",
  tags,
  operationId: "createPmnRecord",
  summary: "Create a PMN record",
  description: "See `PmnInput` for the date, photo and scum rules. `meta.id` is the new record id.",
  request: { body },
  responses: { 201: { description: "Created.", content: json(pmnRecordEnvelope) } },
});

export const updatePmn = defineRoute({
  method: "patch",
  path: "/v1/pmn-records/{id}",
  role: "admin",
  tags,
  operationId: "updatePmnRecord",
  summary: "Update a PMN record",
  description: "Partial update. The date and scum rules apply to the merged record.",
  request: { params: idParam, body },
  responses: {
    200: { description: "Updated.", content: json(pmnRecordEnvelope) },
    404: notFoundResponse,
  },
});

export const deletePmn = defineRoute({
  method: "delete",
  path: "/v1/pmn-records/{id}",
  role: "admin",
  tags,
  operationId: "deletePmnRecord",
  summary: "Delete a PMN record",
  request: { params: idParam },
  responses: { 204: { description: "Deleted." }, 404: notFoundResponse },
});

export const getScumPhotoUrl = defineRoute({
  method: "get",
  path: "/v1/scum-photos/{id}/url",
  tags,
  operationId: "getScumPhotoUrl",
  summary: "Presigned URL for a scum photo",
  description:
    "Public. An upload is served only while some PMN record lists it in `scum_photos`. " +
    "`meta.expires_in_seconds` is the URL lifetime.",
  security: [{}, { bearerAuth: [] }],
  request: { params: idParam },
  responses: {
    200: {
      description: "URL issued.",
      content: json(
        envelope(presignedGet).extend({
          meta: z.object({ expires_in_seconds: z.int() }),
        }),
      ),
    },
    404: {
      description:
        "`PMN_SCUM_PHOTO_NOT_FOUND`, with no `details`. Deliberately the same for an " +
        "unknown upload and one that no record lists as a scum photo.",
      content: json(errorEnvelope),
    },
  },
});

export function registerPmnRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listPmn, async (c) => {
    const { limit, cursor, has_scum } = c.req.valid("query");
    const { rows, next_cursor } = await listRecords(c.var.db, { limit, cursor, hasScum: has_scum });
    return list(
      c,
      rows,
      { next_cursor },
      "Retrieved PMN records.",
      has_scum === undefined ? undefined : { filters: { has_scum } },
    );
  });

  app.openapi(createPmn, async (c) => {
    const record = await createRecord(c.var.db, c.req.valid("json"));
    return created(c, record, "PMN record created.", { id: record.id });
  });

  app.openapi(updatePmn, async (c) => {
    const { id } = c.req.valid("param");
    const record = await updateRecord(c.var.db, id, c.req.valid("json"));
    if (!record) throw recordNotFound();
    return ok(c, record, "PMN record updated.", { id });
  });

  app.openapi(deletePmn, async (c) => {
    const { id } = c.req.valid("param");
    if (!(await deleteRecord(c.var.db, id))) throw recordNotFound();
    return noContent(c);
  });

  app.openapi(getScumPhotoUrl, async (c) => {
    const { id } = c.req.valid("param");
    const data = await getPublicScumPhotoUrl(c.var.db, c.var.storage, id);
    // Deliberately indistinguishable from "no such upload": this endpoint is public,
    // so it must not reveal which upload ids exist. No `details` for the same reason.
    if (!data) {
      throw new NotFoundError("Scum photo not found", { code: ErrorCodes.PMN_SCUM_PHOTO_NOT_FOUND });
    }
    return ok(c, data, "Scum photo URL issued.", { expires_in_seconds: GET_EXPIRY_SECONDS });
  });
}
