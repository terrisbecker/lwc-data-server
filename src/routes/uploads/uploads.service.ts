import { randomUUID } from "crypto";
import type { Db } from "../../db/index";
import { ApiError, InternalError, UnauthorizedError } from "../../http/api.error";
import { rootCause } from "../../db/errors";
import { invalidField } from "../../hono/validation";
import { ErrorCodes, type ErrorCode } from "../../http/error.codes";
import type { Storage } from "../../storage";
import {
  confirmUploadsForUser,
  findUploadById,
  findUploadsByIds,
  insertUploads,
  listConfirmedUploads,
  type NewUpload,
} from "./uploads.queries";
import { CONTENT_TYPE_EXTENSIONS, type FileRequest, type PresignedGet, type PresignedPut } from "./uploads.schemas";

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
 * Records one pending upload per file (all or none), then presigns a PUT for each.
 * The object key is `uploads/<user id>/<upload id>.<ext>`.
 */
export async function createPresignedPutUrls(
  db: Db,
  storage: Storage,
  userId: string,
  files: FileRequest[],
): Promise<PresignedPut[]> {
  try {
    const rows: NewUpload[] = files.map((file) => {
      const id = randomUUID();
      return {
        id,
        user_id: userId,
        original_name: file.filename,
        object_key: `uploads/${userId}/${id}.${CONTENT_TYPE_EXTENSIONS[file.content_type]}`,
        content_type: file.content_type,
        size_bytes: file.size_bytes,
        status: "pending",
      };
    });
    await insertUploads(db, rows);

    // Awaited inside the try: a bare `return` of the promise would let an S3
    // credential or signing failure escape this catch unclassified (a v2 bug).
    return await Promise.all(
      rows.map(async (row) => ({
        upload_id: row.id!,
        presigned_url: await storage.presignPut(row.object_key, row.content_type),
        object_key: row.object_key,
      })),
    );
  } catch (cause) {
    // A valid token whose account has since been deleted: the upload's user_id
    // foreign key fails. The token no longer identifies anyone, so it is a 401
    // like any invalid token (jwtAuth is stateless and can't see the deletion).
    if ((rootCause(cause) as { code?: unknown }).code === "23503") {
      throw new UnauthorizedError("Unauthorized", { code: ErrorCodes.TOKEN_INVALID, cause });
    }
    throw new UploadsServiceError(
      "Failed to generate presigned upload URLs",
      cause,
      ErrorCodes.UPLOADS_PRESIGN_FAILED,
      "Upload URLs could not be issued. Please try again.",
    );
  }
}

/** Confirms the caller's pending uploads among `ids`; others are skipped. Returns the count. */
export async function confirmUploads(db: Db, userId: string, ids: string[]): Promise<number> {
  try {
    return await confirmUploadsForUser(db, [...new Set(ids)], userId);
  } catch (cause) {
    throw new UploadsServiceError(
      "Failed to confirm uploads",
      cause,
      ErrorCodes.UPLOADS_CONFIRM_FAILED,
      "The uploads could not be confirmed. Please try again.",
    );
  }
}

export async function listUserUploads(db: Db, userId: string, options: { limit: number; cursor?: string }) {
  try {
    return await listConfirmedUploads(db, userId, options);
  } catch (cause) {
    if (cause instanceof ApiError) throw cause; // a bad cursor
    throw new UploadsServiceError(
      "Failed to list uploads",
      cause,
      ErrorCodes.UPLOADS_LIST_FAILED,
      "Your uploads could not be retrieved.",
    );
  }
}

/**
 * A presigned GET for an upload, or undefined when there is no such upload. The
 * caller decides who may see it: the scum-photo route checks the record reference
 * first; GET /v1/uploads/{id}/url lets any volunteer see any upload (photos are
 * shared record attachments), so it has no ownership check.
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
