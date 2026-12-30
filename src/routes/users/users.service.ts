import type { Db } from "../../db/index";
import { rootCause } from "../../db/errors";
import { ApiError, ConflictError, InternalError, NotFoundError } from "../../http/api.error";
import { ErrorCodes, type ErrorCode } from "../../http/error.codes";
import { hashPassword } from "../auth/password";
import {
  deleteUserById,
  findUserById,
  insertUser,
  listUserAccounts,
  updateUserById,
  type NewUser,
  type SafeUser,
} from "./users.queries";
import type { UserCreate, UserUpdate } from "./users.schemas";

// `message` names the failed operation for the log; the client gets the
// per-call-site publicMessage instead.
export class UsersServiceError extends InternalError {
  constructor(
    message: string,
    cause?: unknown,
    code: ErrorCode = ErrorCodes.USERS_READ_FAILED,
    publicMessage = "The request could not be completed.",
  ) {
    super(message, { code, publicMessage, cause });
    this.name = "UsersServiceError";
  }
}

export class UserNotFoundError extends NotFoundError {
  constructor() {
    super("User not found", { code: ErrorCodes.USER_NOT_FOUND });
    this.name = "UserNotFoundError";
  }
}

export class DuplicateEmailError extends ConflictError {
  constructor() {
    super("Email already in use", { code: ErrorCodes.USER_EMAIL_TAKEN });
    this.name = "DuplicateEmailError";
  }
}

// USER_ROLE_UNKNOWN is unreachable in v3: `role` is a Zod enum, so an unknown role
// is a 400 INVALID_FIELD before the service runs. The code stays in ErrorCodes
// (append-only).

/** A unique violation on users.email (the only unique column a write can hit). */
const isDuplicateEmail = (err: unknown) => (rootCause(err) as { code?: unknown }).code === "23505";

/** Re-throws client errors as they are; maps a duplicate email to 409; wraps the rest. */
function wrap(err: unknown, message: string, code: ErrorCode, publicMessage: string): ApiError {
  if (err instanceof ApiError) return err;
  if (isDuplicateEmail(err)) return new DuplicateEmailError();
  return new UsersServiceError(message, err, code, publicMessage);
}

export async function listUsers(db: Db, options: { limit: number; cursor?: string }) {
  try {
    return await listUserAccounts(db, options);
  } catch (err) {
    throw wrap(err, "Failed to fetch users", ErrorCodes.USERS_READ_FAILED, "Users could not be retrieved.");
  }
}

export async function createUser(db: Db, body: UserCreate): Promise<SafeUser> {
  try {
    return await insertUser(db, {
      email: body.email,
      password_hash: await hashPassword(body.password),
      name: body.name,
      role: body.role ?? "volunteer",
    });
  } catch (err) {
    throw wrap(
      err,
      "Failed to create user",
      ErrorCodes.USERS_CREATE_FAILED,
      "The request could not be completed while creating the user.",
    );
  }
}

export async function updateUser(db: Db, id: string, body: UserUpdate): Promise<SafeUser> {
  try {
    const { password, ...rest } = body;
    const values: Partial<NewUser> = { ...rest };
    if (password !== undefined) values.password_hash = await hashPassword(password);

    // `{}` is a valid PATCH; there is nothing to write.
    const user =
      Object.keys(values).length === 0 ? await findUserById(db, id) : await updateUserById(db, id, values);
    if (!user) throw new UserNotFoundError();
    return user;
  } catch (err) {
    throw wrap(
      err,
      "Failed to update user",
      ErrorCodes.USERS_UPDATE_FAILED,
      "The request could not be completed while updating the user.",
    );
  }
}

export async function deleteUser(db: Db, id: string): Promise<void> {
  try {
    if (!(await deleteUserById(db, id))) throw new UserNotFoundError();
  } catch (err) {
    throw wrap(
      err,
      "Failed to delete user",
      ErrorCodes.USERS_DELETE_FAILED,
      "The request could not be completed while deleting the user.",
    );
  }
}
