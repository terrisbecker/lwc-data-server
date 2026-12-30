import bcrypt from "bcryptjs";

/** bcrypt cost for every stored password hash (seed and user admin use the same). */
export const BCRYPT_ROUNDS = 12;

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

// A real hash at the same cost, so checking a password for an unknown account
// takes as long as for a real one. (v2 compared against a malformed string, which
// bcryptjs rejects in well under a millisecond: unknown emails answered ~250x
// faster than real ones.) Computed once, on first use.
let dummyHash: Promise<string> | undefined;
export function timingDummyHash(): Promise<string> {
  dummyHash ??= bcrypt.hash("timing-dummy-not-a-password", BCRYPT_ROUNDS);
  return dummyHash;
}

/**
 * Checks `password` against `hash`, or against the dummy hash when there is no
 * account, so both paths do the same bcrypt work. Always false without a hash.
 */
export async function verifyPassword(password: string, hash: string | undefined): Promise<boolean> {
  const valid = await bcrypt.compare(password, hash ?? (await timingDummyHash()));
  return hash !== undefined && valid;
}
