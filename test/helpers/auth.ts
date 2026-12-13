import jwt from "jsonwebtoken";
import type { Role } from "../../src/db/schema";

export const VOLUNTEER_ID = "00000000-0000-4000-8000-0000000000f1";
export const ADMIN_ID = "00000000-0000-4000-8000-0000000000f2";

/** A v3 token as POST /v1/auth/login signs it. `claims` overrides any field. */
export function mintToken(
  role: Role,
  options: { expiresIn?: number; secret?: string; claims?: Record<string, unknown> } = {},
): string {
  const payload = {
    sub: role === "admin" ? ADMIN_ID : VOLUNTEER_ID,
    email: `${role}@example.org`,
    role,
    ...options.claims,
  };
  return jwt.sign(payload, options.secret ?? process.env.JWT_SECRET!, {
    expiresIn: options.expiresIn ?? 3600,
  });
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
