import { randomUUID } from "crypto";
import type { Context, ErrorHandler, NotFoundHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { ApiError, BadRequestError, NotFoundError } from "../http/api.error";
import { ErrorCodes } from "../http/error.codes";
import { JSON_BODY_LIMIT_LABEL } from "../http/limits";
import { logError } from "../http/log";
import type { AppEnv } from "./env";
import { errorBody } from "./respond";

/** The 413 every body-size rejection returns (bodyLimit and any HTTPException). */
export function payloadTooLarge(cause?: unknown): ApiError {
  return new ApiError("Request body over the size limit", {
    status: 413,
    code: ErrorCodes.PAYLOAD_TOO_LARGE,
    publicMessage: `The request body is larger than the ${JSON_BODY_LIMIT_LABEL} limit.`,
    cause,
  });
}

/** The 415 for a body route called without a JSON body (requireJsonBody and Hono's validator). */
export function unsupportedMediaType(cause?: unknown): ApiError {
  return new ApiError("Request media type rejected", {
    status: 415,
    code: ErrorCodes.UNSUPPORTED_MEDIA_TYPE,
    publicMessage: "The request body must be application/json.",
    cause,
  });
}

/**
 * Hono's own 4xx. The validators throw these before a route's hook can run:
 * malformed JSON (400) and a body whose media type the route doesn't accept (415).
 * `err.message` is never echoed: it can quote a fragment of the raw body.
 */
function fromHttpException(err: HTTPException): ApiError {
  if (err.status === 413) return payloadTooLarge(err);
  if (err.status === 415) return unsupportedMediaType(err);
  if (err.status === 400 && /malformed json/i.test(err.message)) {
    return new ApiError("Request body is not valid JSON", {
      status: 400,
      code: ErrorCodes.MALFORMED_JSON,
      publicMessage: "The request body is not valid JSON.",
      cause: err,
    });
  }
  if (err.status >= 400 && err.status < 500) {
    return new BadRequestError("The request was not valid.", {
      status: err.status,
      code: ErrorCodes.INVALID_FIELD,
      cause: err,
    });
  }
  return new ApiError("Unhandled HTTPException", { status: 500, cause: err });
}

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof HTTPException) return fromHttpException(err);
  return new ApiError("Unhandled error", {
    status: 500,
    code: ErrorCodes.INTERNAL_ERROR,
    cause: err,
  });
}

/**
 * Logs one structured line keyed by requestId (with the redacted cause chain) and
 * responds with the error envelope. Internal wording, stacks and DB detail stay
 * server-side.
 */
function respondWithError(c: Context<AppEnv>, apiError: ApiError) {
  // Defensive fallback in case the requestId middleware is ever unmounted.
  const requestId = c.get("requestId") ?? randomUUID();
  logError(
    {
      requestId,
      method: c.req.method,
      path: c.req.path,
      userId: c.get("user")?.id,
      status: apiError.status,
      code: apiError.code,
    },
    apiError,
  );
  return c.json(errorBody(apiError, requestId), apiError.status as 400);
}

/** app.onError: anything thrown in a handler, hook or middleware ends up here. */
export const onError: ErrorHandler<AppEnv> = (err, c) => respondWithError(c, toApiError(err));

/** app.notFound: unmatched routes get the JSON envelope, never a plain-text 404. */
export const notFound: NotFoundHandler<AppEnv> = (c) =>
  respondWithError(
    c,
    new NotFoundError("The requested endpoint does not exist.", {
      code: ErrorCodes.ROUTE_NOT_FOUND,
      details: { method: c.req.method, path: c.req.path },
    }),
  );
