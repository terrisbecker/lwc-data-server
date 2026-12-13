import { z } from "@hono/zod-openapi";
import { UPLOAD_STATUSES } from "../../db/schema";
import { paginationQuery } from "../../http/pagination";
import { envelope, instantOut, listEnvelope, text } from "../../schemas/common";
import { GET_EXPIRY_SECONDS, PUT_EXPIRY_SECONDS } from "../../storage";

/** Uploads (CHANGELOG-v3.md §4 "Uploads"): v2's camelCase keys are snake_case now. */

/** Allowed content type → object-key extension. The enum below is derived from it. */
export const CONTENT_TYPE_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
} as const;

export type UploadContentType = keyof typeof CONTENT_TYPE_EXTENSIONS;

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

export const uploadContentType = z
  .enum(Object.keys(CONTENT_TYPE_EXTENSIONS) as [UploadContentType, ...UploadContentType[]])
  .openapi("UploadContentType");

export const uploadStatus = z.enum(UPLOAD_STATUSES).openapi("UploadStatus");

export const upload = z
  .object({
    id: z.uuid(),
    user_id: z.uuid(),
    original_name: z.string(),
    object_key: z.string(),
    content_type: z.string(),
    size_bytes: z.int(),
    status: uploadStatus,
    created_at: instantOut,
    updated_at: instantOut,
  })
  .openapi("Upload");

export const presignRequest = z
  .strictObject({
    files: z
      .array(
        z.strictObject({
          filename: text(),
          content_type: uploadContentType,
          size_bytes: z.int().min(1).max(MAX_UPLOAD_BYTES),
        }),
      )
      .min(1)
      .max(10),
  })
  .openapi("PresignRequest");

export type FileRequest = z.infer<typeof presignRequest>["files"][number];

export const presignedPut = z
  .object({
    upload_id: z.uuid(),
    presigned_url: z.url(),
    object_key: z.string(),
  })
  .openapi("PresignedPut");

export type PresignedPut = z.infer<typeof presignedPut>;

export const confirmRequest = z
  .strictObject({ upload_ids: z.array(z.uuid()).min(1) })
  .openapi("ConfirmRequest");

export const confirmResult = z.object({ confirmed: z.int().min(0) }).openapi("ConfirmResult");

/** A presigned download URL. `meta.expires_in_seconds` is its lifetime. */
export const presignedGet = z
  .object({
    url: z.url(),
    content_type: z.string(),
    original_name: z.string(),
  })
  .openapi("PresignedGet");

export type PresignedGet = z.infer<typeof presignedGet>;

const expiresIn = (seconds: number) =>
  z.int().openapi({ description: "URL lifetime in seconds.", example: seconds });

export const presignedPutList = z.object({
  data: z.array(presignedPut),
  message: z.string().optional(),
  meta: z.object({ count: z.int(), expires_in_seconds: expiresIn(PUT_EXPIRY_SECONDS) }),
});

export const confirmEnvelope = z.object({
  ...envelope(confirmResult).shape,
  meta: z.object({ requested: z.int(), confirmed: z.int(), skipped: z.int() }),
});

export const presignedGetEnvelope = z.object({
  ...envelope(presignedGet).shape,
  meta: z.object({ expires_in_seconds: expiresIn(GET_EXPIRY_SECONDS) }),
});

export const listUploadsQuery = paginationQuery;
export const uploadList = listEnvelope(upload);
