import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../hono/env";
import { created, list, ok } from "../../hono/respond";
import { NotFoundError } from "../../http/api.error";
import { ErrorCodes } from "../../http/error.codes";
import { defineRoute } from "../../http/route";
import { errorEnvelope, idParam } from "../../schemas/common";
import { GET_EXPIRY_SECONDS, PUT_EXPIRY_SECONDS } from "../../storage";
import {
  confirmEnvelope,
  confirmRequest,
  listUploadsQuery,
  presignRequest,
  presignedGetEnvelope,
  presignedPutList,
  uploadList,
} from "./uploads.schemas";
import { confirmUploads, createPresignedPutUrls, getPresignedGetUrl, listUserUploads } from "./uploads.service";

const tags = ["Uploads"];
const json = <T>(schema: T) => ({ "application/json": { schema } });

export const listUploads = defineRoute({
  method: "get",
  path: "/v1/uploads",
  role: "volunteer",
  tags,
  operationId: "listUploads",
  summary: "List your uploads",
  description:
    "Your own confirmed uploads, newest first. Paginated: follow `meta.next_cursor` until it is null.",
  request: { query: listUploadsQuery },
  responses: { 200: { description: "A page of uploads.", content: json(uploadList) } },
});

export const createPresignedUploadUrls = defineRoute({
  method: "post",
  path: "/v1/uploads/presigned-urls",
  role: "volunteer",
  tags,
  operationId: "createPresignedUploadUrls",
  summary: "Request presigned PUT URLs",
  description:
    "Up to 10 files per call, each 1 byte to 10 MB. PUT the raw bytes to each `presigned_url` " +
    "with the declared `Content-Type`, then call `POST /v1/uploads/confirm`. " +
    "`meta.expires_in_seconds` is the URL lifetime.",
  request: { body: { required: true, content: json(presignRequest) } },
  responses: { 201: { description: "URLs issued.", content: json(presignedPutList) } },
});

export const confirmUploadsRoute = defineRoute({
  method: "post",
  path: "/v1/uploads/confirm",
  role: "volunteer",
  tags,
  operationId: "confirmUploads",
  summary: "Confirm finished uploads",
  description:
    "Marks your pending uploads confirmed. Ids that don't exist, aren't yours or are already " +
    "confirmed are skipped, and the response is still `200`; `meta.requested`, " +
    "`meta.confirmed` and `meta.skipped` show the shortfall.",
  request: { body: { required: true, content: json(confirmRequest) } },
  responses: { 200: { description: "Confirmed.", content: json(confirmEnvelope) } },
});

export const getUploadUrl = defineRoute({
  method: "get",
  path: "/v1/uploads/{id}/url",
  role: "volunteer",
  tags,
  operationId: "getUploadUrl",
  summary: "Presigned URL for any upload",
  description: "Any upload, not only your own. `meta.expires_in_seconds` is the URL lifetime.",
  request: { params: idParam },
  responses: {
    200: { description: "URL issued.", content: json(presignedGetEnvelope) },
    404: { description: "UPLOAD_NOT_FOUND", content: json(errorEnvelope) },
  },
});

export function registerUploadRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listUploads, async (c) => {
    const { limit, cursor } = c.req.valid("query");
    const { rows, next_cursor } = await listUserUploads(c.var.db, c.var.user!.id, { limit, cursor });
    return list(c, rows, { next_cursor }, "Retrieved your uploads.");
  });

  app.openapi(createPresignedUploadUrls, async (c) => {
    const { files } = c.req.valid("json");
    const data = await createPresignedPutUrls(c.var.db, c.var.storage, c.var.user!.id, files);
    return created(c, data, "Upload URLs issued.", {
      count: data.length,
      expires_in_seconds: PUT_EXPIRY_SECONDS,
    });
  });

  app.openapi(confirmUploadsRoute, async (c) => {
    const { upload_ids } = c.req.valid("json");
    const confirmed = await confirmUploads(c.var.db, c.var.user!.id, upload_ids);
    // A partial confirm is still a 200; the message and meta show the shortfall.
    return ok(c, { confirmed }, `Confirmed ${confirmed} of ${upload_ids.length} uploads.`, {
      requested: upload_ids.length,
      confirmed,
      skipped: upload_ids.length - confirmed,
    });
  });

  app.openapi(getUploadUrl, async (c) => {
    const { id } = c.req.valid("param");
    const data = await getPresignedGetUrl(c.var.db, c.var.storage, id);
    if (!data) throw new NotFoundError("Upload not found", { code: ErrorCodes.UPLOAD_NOT_FOUND });
    return ok(c, data, "Download URL issued.", { expires_in_seconds: GET_EXPIRY_SECONDS });
  });
}
