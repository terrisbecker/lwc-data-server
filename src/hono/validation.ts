import type { Hook } from "@hono/zod-openapi";
import type { z } from "zod";
import { BadRequestError } from "../http/api.error";
import { ErrorCodes } from "../http/error.codes";
import type { AppEnv } from "./env";

/**
 * Maps a failed Zod request validation to the standard 400 envelope (the codes
 * and messages v2's express-openapi-validator mapping produced).
 *
 *   - a bad UUID in a path parameter          → INVALID_ID "Invalid id"
 *   - a bad UUID anywhere else                → INVALID_ID "<field> must be a UUID"
 *   - a missing or empty top-level body field → MISSING_FIELD "<field> is required"
 *   - anything else                           → INVALID_FIELD
 *
 * `details.errors` lists every issue as `{ field, message }`. Messages name the
 * field and the expectation and never echo the input.
 */

type Issue = z.core.$ZodIssue;
type Target = "json" | "query" | "param" | "header" | "cookie" | "form";

/** Body fields are bare (`files.0.size_bytes`); others are prefixed (`query.limit`). */
const LOCATION: Record<Target, string> = {
  json: "body",
  form: "body",
  query: "query",
  param: "params",
  header: "headers",
  cookie: "cookies",
};

function fieldName(target: Target, path: PropertyKey[]): string {
  const dotted = path.map(String).join(".");
  if (LOCATION[target] === "body") return dotted || "body";
  return dotted ? `${LOCATION[target]}.${dotted}` : LOCATION[target];
}

const FORMAT_LABEL: Record<string, string> = {
  uuid: "a UUID",
  date: "a date (YYYY-MM-DD)",
  datetime: "an ISO-8601 date-time with an offset",
  email: "an email address",
  url: "a URL",
};

function sizeUnit(origin: string): string {
  if (origin === "string") return " characters";
  if (origin === "array" || origin === "set") return " items";
  return "";
}

function describe(issue: Issue, field: string): string {
  switch (issue.code) {
    case "invalid_type":
      return `${field} must be ${issue.expected === "array" || issue.expected === "object" ? "an" : "a"} ${issue.expected}`;
    case "invalid_value":
      return `${field} must be one of: ${issue.values.map((v) => JSON.stringify(v)).join(", ")}`;
    case "invalid_format":
      // A schema's own pattern (e.g. `text`'s no-NUL rule) carries its message.
      if (issue.format === "regex") return `${field} ${issue.message}`;
      return `${field} must be ${FORMAT_LABEL[issue.format] ?? `a valid ${issue.format}`}`;
    case "too_small":
      return `${field} must be at least ${String(issue.minimum)}${sizeUnit(issue.origin)}`;
    case "too_big":
      return `${field} must be at most ${String(issue.maximum)}${sizeUnit(issue.origin)}`;
    case "not_multiple_of":
      return `${field} must be a multiple of ${String(issue.divisor)}`;
    default:
      return `${field} is not valid`;
  }
}

interface FieldError {
  field: string;
  message: string;
}

/** One issue → one or more `{ field, message }` (unrecognized_keys names each key). */
function toFieldErrors(target: Target, issue: Issue): FieldError[] {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => {
      const field = fieldName(target, [...issue.path, key]);
      return { field, message: `${field} is not an allowed field` };
    });
  }
  // z.iso.datetime() etc. report `invalid_format`, but a custom refine can't be
  // described generically, so it keeps its own message.
  if (issue.code === "custom") {
    const field = fieldName(target, issue.path);
    return [{ field, message: `${field} ${issue.message}` }];
  }
  const field = fieldName(target, issue.path);
  return [{ field, message: describe(issue, field) }];
}

function isUuidIssue(issue: Issue): boolean {
  return issue.code === "invalid_format" && issue.format === "uuid";
}

/** A required top-level body field that is absent, or a string that must be non-empty. */
function isMissing(target: Target, issue: Issue, input: unknown): boolean {
  if (LOCATION[target] !== "body" || issue.path.length !== 1) return false;
  if (input === null || typeof input !== "object" || Array.isArray(input)) return false;
  const value = (input as Record<PropertyKey, unknown>)[issue.path[0]!];
  if (issue.code === "invalid_type" && value === undefined) return true;
  return (
    issue.code === "too_small" && issue.origin === "string" && issue.minimum === 1 && value === ""
  );
}

export function toValidationError(target: Target, error: z.ZodError, input: unknown): BadRequestError {
  const issues = error.issues;
  const errors = issues.flatMap((issue) => toFieldErrors(target, issue));

  const uuid = issues.find(isUuidIssue);
  if (uuid && target === "param") {
    return new BadRequestError("Invalid id", {
      code: ErrorCodes.INVALID_ID,
      details: { field: uuid.path.map(String).join("."), expected: "UUID" },
      cause: error,
    });
  }
  if (uuid) {
    const field = fieldName(target, uuid.path);
    return new BadRequestError(`${field} must be a UUID`, {
      code: ErrorCodes.INVALID_ID,
      details: { field, expected: "UUID", errors },
      cause: error,
    });
  }

  const missing = issues.find((issue) => isMissing(target, issue, input));
  if (missing) {
    const field = fieldName(target, missing.path);
    return new BadRequestError(`${field} is required`, {
      code: ErrorCodes.MISSING_FIELD,
      details: { field, errors },
      cause: error,
    });
  }

  const first = errors[0];
  return new BadRequestError(first?.message ?? "The request does not match the API contract.", {
    code: ErrorCodes.INVALID_FIELD,
    details: { field: first?.field, errors },
    cause: error,
  });
}

/**
 * OpenAPIHono's defaultHook. Throws, so onError logs and shapes the response like
 * any other error.
 */
export const validationHook: Hook<unknown, AppEnv, string, unknown> = (result) => {
  if (!result.success) {
    // @hono/zod-validator passes the raw input as `data` on failure too; the type
    // doesn't say so.
    const input = (result as { data?: unknown }).data;
    throw toValidationError(result.target as Target, result.error, input);
  }
};

/**
 * A 400 INVALID_FIELD for a rule only a service can check (an unknown upload id, a
 * date that disagrees with another field), shaped like the hook's:
 * `{ field, errors: [{ field, message }] }`. The first message is the public one.
 */
export function invalidField(field: string, errors: FieldError[]): BadRequestError {
  return new BadRequestError(errors[0]!.message, {
    code: ErrorCodes.INVALID_FIELD,
    details: { field, errors },
  });
}
