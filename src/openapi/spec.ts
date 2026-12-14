import { readFileSync } from "fs";
import path from "path";

/**
 * The committed contract at the repo root, generated from the routes by
 * `npm run openapi:emit` (scripts/emit-openapi.ts). Resolved from the working
 * directory, the same convention dotenv uses for `.env`: dev runs from the repo
 * root, and the production image copies the spec into its WORKDIR (`/app`).
 */
export const SPEC_PATH = path.join(process.cwd(), "openapi.yaml");

/**
 * Read at startup: a missing spec throws at boot rather than on the first request
 * (fail-closed, like the JWT_SECRET check).
 */
export function readSpec(file = SPEC_PATH): string {
  return readFileSync(file, "utf8");
}
