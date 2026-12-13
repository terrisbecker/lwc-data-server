import { z } from "@hono/zod-openapi";

/** A presigned download URL. `meta.expires_in_seconds` is its lifetime. */
export const presignedGet = z
  .object({
    url: z.url(),
    content_type: z.string(),
    original_name: z.string(),
  })
  .openapi("PresignedGet");

export type PresignedGet = z.infer<typeof presignedGet>;
