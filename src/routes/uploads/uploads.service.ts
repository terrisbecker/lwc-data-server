import type { Db } from "../../db/index";
import type { ApiError } from "../../http/api.error";
import { InternalError } from "../../http/api.error";
import { invalidField } from "../../hono/validation";
import { ErrorCodes, type ErrorCode } from "../../http/error.codes";
import type { Storage } from "../../storage";
import { findUploadById, findUploadsByIds } from "./uploads.queries";
import type { PresignedGet } from "./uploads.schemas";

// `message` names the failed operation for the log; the client sees publicMessage.
export class UploadsServiceError extends InternalError {
  constructor(
    message: string,
    cause?: unknown,
    code: ErrorCode = ErrorCodes.UPLOADS_LIST_FAILED,
    publicMessage = "The request could not be completed.",
  ) {
    super(message, { code, publicMessage, cause });
    this.name = "UploadsServiceError";
  }
}

/**
 * A presigned GET for an upload, or undefined when there is no such upload. The
 * caller decides who may see it: the scum-photo route checks the record reference
 * first; the uploads route (3c-uploads) gates on requireRole("volunteer").
 */
export async function getPresignedGetUrl(
  db: Db,
  storage: Storage,
  uploadId: string,
): Promise<PresignedGet | undefined> {
  try {
    const record = await findUploadById(db, uploadId);
    if (!record) return undefined;
    const url = await storage.presignGet(record.object_key, record.original_name);
    return { url, content_type: record.content_type, original_name: record.original_name };
  } catch (cause) {
    throw new UploadsServiceError(
      "Failed to generate presigned download URL",
      cause,
      ErrorCodes.UPLOADS_DOWNLOAD_URL_FAILED,
      "The download URL could not be issued. Please try again.",
    );
  }
}

/**
 * Every id in a body's `photos` must be an existing upload, in any status: 400
 * INVALID_FIELD naming each bad position (`photos.1`). Any volunteer may view any
 * upload, so saying an id is unknown leaks nothing to the caller. A failed lookup
 * is reported as `lookupFailed(cause)`, the calling feature's own 500.
 */
export async function assertPhotosExist(
  db: Db,
  photos: string[] | undefined,
  lookupFailed: (cause: unknown) => ApiError,
): Promise<void> {
  if (!photos || photos.length === 0) return;
  let found;
  try {
    found = await findUploadsByIds(db, [...new Set(photos)]);
  } catch (cause) {
    throw lookupFailed(cause);
  }
  const known = new Set(found.map((u) => u.id));
  const errors = photos.flatMap((id, i) =>
    known.has(id) ? [] : [{ field: `photos.${i}`, message: `photos.${i} must be an existing upload` }],
  );
  if (errors.length > 0) throw invalidField("photos", errors);
}
