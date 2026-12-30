import { bodyLimit as honoBodyLimit } from "hono/body-limit";
import { JSON_BODY_LIMIT_BYTES } from "../../http/limits";
import { payloadTooLarge } from "../errors";

/** Request bodies over JSON_BODY_LIMIT_BYTES get 413 PAYLOAD_TOO_LARGE. */
export const bodyLimit = honoBodyLimit({
  maxSize: JSON_BODY_LIMIT_BYTES,
  onError: () => {
    throw payloadTooLarge();
  },
});
