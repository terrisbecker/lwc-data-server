import type { Db } from "../../db/index";
import { ApiError, ForbiddenError, InternalError, UnauthorizedError } from "../../http/api.error";
import { ErrorCodes } from "../../http/error.codes";
import { signToken } from "../../hono/middleware/jwt-auth";
import { findUserByEmail } from "./auth.queries";
import type { LoginResult } from "./auth.schemas";
import { verifyPassword } from "./password";

/** `message` is for the log; the client gets the non-specific publicMessage. */
export class AuthServiceError extends InternalError {
  constructor(message: string, cause?: unknown) {
    super(message, {
      code: ErrorCodes.AUTH_LOGIN_FAILED,
      publicMessage: "Sign-in could not be completed. Please try again.",
      cause,
    });
    this.name = "AuthServiceError";
  }
}

/**
 * Thrown for both an unknown email and a wrong password. The wording must stay
 * identical in the two cases: with the equal-cost bcrypt check in verifyPassword,
 * that is what prevents user enumeration.
 */
export class InvalidCredentialsError extends UnauthorizedError {
  constructor() {
    super("Invalid email or password", { code: ErrorCodes.INVALID_CREDENTIALS });
    this.name = "InvalidCredentialsError";
  }
}

export class InactiveUserError extends ForbiddenError {
  constructor() {
    super("Account is inactive", { code: ErrorCodes.ACCOUNT_INACTIVE });
    this.name = "InactiveUserError";
  }
}

export async function loginUser(db: Db, email: string, password: string): Promise<LoginResult> {
  try {
    const user = await findUserByEmail(db, email);
    const valid = await verifyPassword(password, user?.password_hash);
    if (!user || !valid) throw new InvalidCredentialsError();
    // Only reported once the password is right, so it reveals nothing to a guesser.
    if (!user.is_active) throw new InactiveUserError();

    const claims = { id: user.id, email: user.email, role: user.role };
    return { token: signToken(claims), user: claims };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new AuthServiceError("Login failed", err);
  }
}
