import type { Db } from "../../db/index";
import type { NewPmnRecord, PmnRecord } from "../../db/schema";
import { ApiError, BadRequestError, InternalError } from "../../http/api.error";
import { ErrorCodes, type ErrorCode } from "../../http/error.codes";
import type { Storage } from "../../storage";
import { findUploadsByIds } from "../uploads/uploads.queries";
import { getPresignedGetUrl } from "../uploads/uploads.service";
import type { PresignedGet } from "../uploads/uploads.schemas";
import {
  deletePmnRecordById,
  findPmnRecordById,
  insertPmnRecord,
  isReferencedAsScumPhoto,
  listPmnRecords,
  updatePmnRecordById,
  type ListPmnOptions,
} from "./pmn.queries";
import type { PmnInput } from "./pmn.schemas";

// `message` names the failed operation for the log; the client sees publicMessage.
export class PmnServiceError extends InternalError {
  constructor(
    message: string,
    cause?: unknown,
    code: ErrorCode = ErrorCodes.PMN_READ_FAILED,
    publicMessage = "The request could not be completed.",
  ) {
    super(message, { code, publicMessage, cause });
    this.name = "PmnServiceError";
  }
}

// Client input problems — the message is safe to return in a 400 response.
export class PmnValidationError extends BadRequestError {
  constructor(message: string, details?: unknown) {
    super(message, { code: ErrorCodes.PMN_SCUM_RULE_VIOLATION, details });
    this.name = "PmnValidationError";
  }
}

/** A 400 INVALID_FIELD shaped like the validator's: `{ field, errors: [{ field, message }] }`. */
function invalidField(field: string, errors: { field: string; message: string }[]): BadRequestError {
  return new BadRequestError(errors[0]!.message, {
    code: ErrorCodes.INVALID_FIELD,
    details: { field, errors },
  });
}

type Operation = "create" | "update";

const WRITE_FAILED: Record<Operation, { code: ErrorCode; message: string; publicMessage: string }> = {
  create: {
    code: ErrorCodes.PMN_CREATE_FAILED,
    message: "Failed to create PMN record",
    publicMessage: "The request could not be completed while saving the PMN record.",
  },
  update: {
    code: ErrorCodes.PMN_UPDATE_FAILED,
    message: "Failed to update PMN record",
    publicMessage: "The request could not be completed while updating the PMN record.",
  },
};

function writeFailed(op: Operation, cause: unknown): PmnServiceError {
  const { code, message, publicMessage } = WRITE_FAILED[op];
  return new PmnServiceError(message, cause, code, publicMessage);
}

// ---------- dates ----------

const pacificDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The Pacific local date of an instant, "YYYY-MM-DD". */
export function pacificDate(at: Date): string {
  return pacificDay.format(at);
}

interface DateFields {
  sampled_on?: string | null;
  sampled_at?: Date | null;
}

/**
 * `sampled_on` is the Pacific date of `sampled_at` whenever `sampled_at` is set
 * (CHANGELOG-v3.md §4). A body that sets `sampled_at` without `sampled_on` gets it
 * filled in; otherwise the merged record must already agree. Returns the
 * `sampled_on` to write, or undefined to leave it alone.
 */
function resolveSampledOn(body: DateFields, existing: DateFields = {}): string | null | undefined {
  let sampledOn = body.sampled_on;
  if (sampledOn === undefined && body.sampled_at) sampledOn = pacificDate(body.sampled_at);

  const on = sampledOn !== undefined ? sampledOn : existing.sampled_on;
  const at = body.sampled_at !== undefined ? body.sampled_at : existing.sampled_at;
  if (at && on !== pacificDate(at)) {
    const message = "sampled_on must be the Pacific date of sampled_at";
    throw invalidField("sampled_on", [{ field: "sampled_on", message }]);
  }
  return sampledOn;
}

// ---------- photos ----------

/** Every id in a body's `photos` must be an existing upload (any status). */
async function assertPhotosExist(db: Db, photos: string[] | undefined, op: Operation): Promise<void> {
  if (!photos || photos.length === 0) return;
  let found;
  try {
    found = await findUploadsByIds(db, [...new Set(photos)]);
  } catch (cause) {
    throw writeFailed(op, cause);
  }
  const known = new Set(found.map((u) => u.id));
  const errors = photos.flatMap((id, i) =>
    known.has(id) ? [] : [{ field: `photos.${i}`, message: `photos.${i} must be an existing upload` }],
  );
  if (errors.length > 0) throw invalidField("photos", errors);
}

// ---------- scum ----------

// Field types and the 10-photo cap are enforced by the contract, and the merged-in
// existing row comes from the DB, so these are plain values here.
interface ScumFields {
  has_scum?: boolean;
  scum_photos?: string[];
  photos?: string[];
}

// Enforces scum invariants on the effective (post-merge) record and returns the
// has_scum value to persist. Scum photos become publicly viewable, so every id
// must be a confirmed image upload. Ported unchanged from v2.
async function validateScum(
  db: Db,
  merged: ScumFields,
  hasScumProvided: boolean,
): Promise<boolean | undefined> {
  const { has_scum: hasScum, scum_photos, photos } = merged;
  if (!scum_photos || scum_photos.length === 0) return hasScum;

  if (hasScum === false) {
    throw new PmnValidationError(
      hasScumProvided
        ? "has_scum cannot be false when scum_photos is non-empty"
        : "Record has scum photos; clear scum_photos to set has_scum to false",
      { field: "has_scum" },
    );
  }
  if (photos?.some((id) => scum_photos.includes(id))) {
    throw new PmnValidationError("An upload cannot appear in both photos and scum_photos", {
      field: "scum_photos",
    });
  }

  const unique = [...new Set(scum_photos)];
  let uploads;
  try {
    uploads = await findUploadsByIds(db, unique);
  } catch (cause) {
    throw new PmnServiceError(
      "Failed to look up scum photo uploads",
      cause,
      ErrorCodes.PMN_SCUM_LOOKUP_FAILED,
      "Scum photos could not be verified while saving the record.",
    );
  }
  const valid = new Set(
    uploads
      .filter((u) => u.status === "confirmed" && u.content_type.startsWith("image/"))
      .map((u) => u.id),
  );
  if (unique.some((id) => !valid.has(id))) {
    throw new PmnValidationError("Every scum photo must be a confirmed image upload", {
      field: "scum_photos",
    });
  }

  return true;
}

// ---------- operations ----------

/** The DB shape of a validated body: `sampled_at` arrives as an ISO string. */
function toValues(input: PmnInput): Partial<NewPmnRecord> {
  const { sampled_at, ...rest } = input;
  return sampled_at === undefined ? rest : { ...rest, sampled_at: sampled_at === null ? null : new Date(sampled_at) };
}

/** Runs the checks the contract can't express and returns the values to write. */
async function prepare(
  db: Db,
  input: PmnInput,
  op: Operation,
  existing?: PmnRecord,
): Promise<Partial<NewPmnRecord>> {
  const values = toValues(input);

  const sampledOn = resolveSampledOn(values, existing);
  if (sampledOn !== undefined) values.sampled_on = sampledOn;

  const merged = { ...existing, ...values } as ScumFields;
  // A body that sets scum_photos without has_scum lets the server decide has_scum,
  // as on create. (v2 kept the stored value here, so adding photos to a record with
  // has_scum: false was a 400.)
  if (input.scum_photos !== undefined && input.has_scum === undefined) delete merged.has_scum;
  const hasScum = await validateScum(db, merged, input.has_scum !== undefined);
  if (hasScum !== undefined) values.has_scum = hasScum;

  await assertPhotosExist(db, input.photos, op);
  return values;
}

export async function listRecords(db: Db, options: ListPmnOptions) {
  try {
    return await listPmnRecords(db, options);
  } catch (cause) {
    if (cause instanceof ApiError) throw cause; // a bad cursor
    throw new PmnServiceError(
      "Failed to fetch PMN records",
      cause,
      ErrorCodes.PMN_READ_FAILED,
      "PMN field data could not be retrieved.",
    );
  }
}

export async function createRecord(db: Db, input: PmnInput): Promise<PmnRecord> {
  const values = await prepare(db, input, "create");
  try {
    return await insertPmnRecord(db, values);
  } catch (cause) {
    throw writeFailed("create", cause);
  }
}

/** undefined when there is no such record. */
export async function updateRecord(db: Db, id: string, input: PmnInput): Promise<PmnRecord | undefined> {
  let existing;
  try {
    existing = await findPmnRecordById(db, id);
  } catch (cause) {
    throw writeFailed("update", cause);
  }
  if (!existing) return undefined;

  const values = await prepare(db, input, "update", existing);
  // `{}` is a valid PATCH; there is nothing to write.
  if (Object.keys(values).length === 0) return existing;

  try {
    return await updatePmnRecordById(db, id, values);
  } catch (cause) {
    throw writeFailed("update", cause);
  }
}

/** false when there is no such record. */
export async function deleteRecord(db: Db, id: string): Promise<boolean> {
  try {
    return await deletePmnRecordById(db, id);
  } catch (cause) {
    throw new PmnServiceError(
      "Failed to delete PMN record",
      cause,
      ErrorCodes.PMN_DELETE_FAILED,
      "The request could not be completed while deleting the PMN record.",
    );
  }
}

// Public access to an upload, granted only while some PMN record lists it as a
// scum photo. Unknown and non-scum uploads both return undefined (404) so this
// endpoint doesn't reveal which upload ids exist.
export async function getPublicScumPhotoUrl(
  db: Db,
  storage: Storage,
  uploadId: string,
): Promise<PresignedGet | undefined> {
  let referenced;
  try {
    referenced = await isReferencedAsScumPhoto(db, uploadId);
  } catch (cause) {
    throw new PmnServiceError(
      "Failed to look up scum photo",
      cause,
      ErrorCodes.PMN_SCUM_LOOKUP_FAILED,
      "The scum photo could not be looked up.",
    );
  }
  if (!referenced) return undefined;
  return getPresignedGetUrl(db, storage, uploadId);
}
