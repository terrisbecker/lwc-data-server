import jwt from "jsonwebtoken";
import { createMiddleware } from "hono/factory";
import { UnauthorizedError } from "../../http/api.error";
import { ErrorCodes } from "../../http/error.codes";
import { redact } from "../../http/log";
import { ROLES, type Role } from "../../db/schema";
import type { AppEnv } from "../env";
import { fail } from "../respond";

if (!process.env.JWT_SECRET) {
  throw new Error(
    "JWT_SECRET is not set. Refusing to start — configure JWT_SECRET in the environment.",
  );
}
const JWT_SECRET: string = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? "8h";

/** What POST /v1/auth/login signs. */
export interface JwtPayload {
  sub: string;
  email: string;
  role: Role;
  iat?: number;
  exp?: number;
}

/**
 * Signs a login token. Lives beside the verifier so the algorithm, secret and
 * claim shape are defined once.
 */
export function signToken(user: { id: string; email: string; role: Role }): string {
  const claims: Omit<JwtPayload, "iat" | "exp"> = { sub: user.id, email: user.email, role: user.role };
  // @types/jsonwebtoken types expiresIn as a branded ms string; any ms duration works.
  return jwt.sign(claims, JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });
}

/** A verified token whose claims aren't the v3 shape (e.g. a v2 `roles[]` token). */
class InvalidClaimsError extends Error {
  constructor() {
    super("token claims are not the expected shape");
    this.name = "InvalidClaimsError";
  }
}

function toPayload(decoded: unknown): JwtPayload {
  const p = decoded as Partial<JwtPayload> | null;
  if (
    !p ||
    typeof p !== "object" ||
    typeof p.sub !== "string" ||
    typeof p.email !== "string" ||
    !(ROLES as readonly unknown[]).includes(p.role)
  ) {
    throw new InvalidClaimsError();
  }
  return p as JwtPayload;
}

/**
 * Optional JWT extraction, on every /v1 route except /v1/auth/*.
 *
 * No Authorization header → guest (passes through).
 * Valid Bearer token → c.set("user", { id, email, role }).
 * Malformed / expired / tampered token → 401, never downgraded to guest.
 *
 * The body is a flat "Unauthorized" in every failure case; only `error.code`
 * tells TOKEN_EXPIRED from TOKEN_INVALID. The reason is logged, the token never.
 */
export const jwtAuth = createMiddleware<AppEnv>(async (c, next) => {
  const authHeader = c.req.header("authorization");

  if (!authHeader) {
    c.set("user", undefined);
    return next();
  }

  if (!authHeader.startsWith("Bearer ")) {
    return fail(c, new UnauthorizedError("Unauthorized"));
  }

  try {
    const payload = toPayload(jwt.verify(authHeader.slice(7), JWT_SECRET, { algorithms: ["HS256"] }));
    c.set("user", { id: payload.sub, email: payload.email, role: payload.role });
  } catch (err) {
    const name = err instanceof Error ? err.name : "UnknownError";
    const code = name === "TokenExpiredError" ? ErrorCodes.TOKEN_EXPIRED : ErrorCodes.TOKEN_INVALID;
    console.error(
      JSON.stringify({
        level: "warn",
        requestId: c.get("requestId"),
        method: c.req.method,
        path: c.req.path,
        status: 401,
        code,
        name,
        message: err instanceof Error ? redact(err.message) : String(err),
      }),
    );
    return fail(c, new UnauthorizedError("Unauthorized", { code }));
  }

  return next();
});
