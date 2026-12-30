/**
 * The JSON request-body cap. bodyLimit (src/hono/middleware/body-limit.ts) enforces
 * it and the 413 message quotes it (payloadTooLarge in src/hono/errors.ts), so the
 * limit and the message can't drift apart.
 */
export const JSON_BODY_LIMIT_BYTES = 1024 * 1024;
export const JSON_BODY_LIMIT_LABEL = `${JSON_BODY_LIMIT_BYTES / (1024 * 1024)}MB`;
