import type { Db } from "../../db/index";
import { rootCause } from "../../db/errors";
import type { NewPhosphateRecord } from "../../db/schema";
import { ApiError, BadRequestError, InternalError } from "../../http/api.error";
import { ErrorCodes, type ErrorCode } from "../../http/error.codes";
import { assertPhotosExist } from "../uploads/uploads.service";
import {
  deletePhosphateRecordById,
  findLocationById,
  findPhosphateRecordById,
  insertPhosphateRecord,
  listPhosphateRecords,
  updatePhosphateRecordById,
  type PhosphateWithLocation,
} from "./phosphate.queries";
import type { PhosphateCreate, PhosphateUpdate } from "./phosphate.schemas";

// `message` names the failed operation for the log; the client sees publicMessage.
export class WatershedServiceError extends InternalError {
  constructor(
    message: string,
    cause?: unknown,
    code: ErrorCode = ErrorCodes.PHOSPHATE_READ_FAILED,
    publicMessage = "The request could not be completed.",
  ) {
    super(message, { code, publicMessage, cause });
    this.name = "WatershedServiceError";
  }
}

/** Client input problems — the message is safe to return in a 400 response. */
export class WatershedValidationError extends BadRequestError {
  constructor(message: string, code: ErrorCode = ErrorCodes.INVALID_FIELD, details?: unknown) {
    super(message, { code, details });
    this.name = "WatershedValidationError";
  }
}

type Operation = "create" | "update";

const WRITE_FAILED: Record<Operation, { code: ErrorCode; message: string; publicMessage: string }> = {
  create: {
    code: ErrorCodes.PHOSPHATE_CREATE_FAILED,
    message: "Failed to create phosphate data record",
    publicMessage: "The request could not be completed while saving the phosphate record.",
  },
  update: {
    code: ErrorCodes.PHOSPHATE_UPDATE_FAILED,
    message: "Failed to update phosphate data record",
    publicMessage: "The request could not be completed while updating the phosphate record.",
  },
};

function writeFailed(op: Operation, cause: unknown): WatershedServiceError {
  const { code, message, publicMessage } = WRITE_FAILED[op];
  return new WatershedServiceError(message, cause, code, publicMessage);
}

const locationUnknown = (details: Record<string, unknown>) =>
  new WatershedValidationError(
    "No sampling location matches the location_id provided.",
    ErrorCodes.PHOSPHATE_LOCATION_UNKNOWN,
    { field: "location_id", ...details },
  );

/**
 * `locations` is a public reference table, so confirming that an id is unknown
 * leaks nothing. This is a 400 rather than a 404 because the offending id is in
 * the request body — a 404 would read as "no such endpoint".
 */
async function assertLocationExists(db: Db, locationId: string): Promise<void> {
  let location;
  try {
    location = await findLocationById(db, locationId);
  } catch (cause) {
    throw new WatershedServiceError(
      "Failed to look up sampling location",
      cause,
      ErrorCodes.PHOSPHATE_READ_FAILED,
      "The sampling location could not be verified.",
    );
  }
  if (!location) throw locationUnknown({ received: locationId });
}

/**
 * A write that loses a race with a location delete fails the foreign key (23503).
 * Belt-and-braces behind assertLocationExists, as in v2.
 */
function writeError(op: Operation, cause: unknown): ApiError {
  if ((rootCause(cause) as { code?: unknown }).code === "23503") return locationUnknown({});
  return writeFailed(op, cause);
}

/** The DB shape of a validated body: `measured_at` arrives as an ISO string. */
function toValues<T extends PhosphateUpdate>(input: T) {
  const { measured_at, ...rest } = input;
  return (measured_at === undefined ? rest : { ...rest, measured_at: new Date(measured_at) }) as Omit<
    T,
    "measured_at"
  > &
    Partial<Pick<NewPhosphateRecord, "measured_at">>;
}

/** Reads a record back after a write, so writes return what reads return. */
async function readBack(db: Db, id: string, op: Operation): Promise<PhosphateWithLocation | undefined> {
  try {
    return await findPhosphateRecordById(db, id);
  } catch (cause) {
    throw writeFailed(op, cause);
  }
}

export async function listRecords(db: Db, options: { limit: number; cursor?: string }) {
  try {
    return await listPhosphateRecords(db, options);
  } catch (cause) {
    if (cause instanceof ApiError) throw cause; // a bad cursor
    throw new WatershedServiceError(
      "Failed to fetch phosphate data",
      cause,
      ErrorCodes.PHOSPHATE_READ_FAILED,
      "Phosphate data could not be retrieved.",
    );
  }
}

export async function createRecord(db: Db, input: PhosphateCreate): Promise<PhosphateWithLocation> {
  await assertLocationExists(db, input.location_id);
  await assertPhotosExist(db, input.photos, (cause) => writeFailed("create", cause));

  let id;
  try {
    id = await insertPhosphateRecord(db, toValues(input) as NewPhosphateRecord);
  } catch (cause) {
    throw writeError("create", cause);
  }
  return (await readBack(db, id, "create"))!;
}

/** undefined when there is no such record. */
export async function updateRecord(
  db: Db,
  id: string,
  input: PhosphateUpdate,
): Promise<PhosphateWithLocation | undefined> {
  if (input.location_id !== undefined) await assertLocationExists(db, input.location_id);
  await assertPhotosExist(db, input.photos, (cause) => writeFailed("update", cause));

  const values = toValues(input);
  // `{}` is a valid PATCH; there is nothing to write.
  if (Object.keys(values).length > 0) {
    let found;
    try {
      found = await updatePhosphateRecordById(db, id, values);
    } catch (cause) {
      throw writeError("update", cause);
    }
    if (!found) return undefined;
  }
  return readBack(db, id, "update");
}

/** false when there is no such record. */
export async function deleteRecord(db: Db, id: string): Promise<boolean> {
  try {
    return await deletePhosphateRecordById(db, id);
  } catch (cause) {
    throw new WatershedServiceError(
      "Failed to delete phosphate data record",
      cause,
      ErrorCodes.PHOSPHATE_DELETE_FAILED,
      "The request could not be completed while deleting the phosphate record.",
    );
  }
}
