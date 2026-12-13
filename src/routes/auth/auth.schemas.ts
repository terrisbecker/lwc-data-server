import { z } from "@hono/zod-openapi";
import { role } from "../../schemas/common";

export const loginRequest = z
  .strictObject({
    email: z.string().min(1),
    password: z.string().min(1),
  })
  .openapi("LoginRequest");

export const loginResult = z
  .object({
    token: z.string().openapi({ description: "JWT for the Authorization header." }),
    user: z.object({ id: z.uuid(), email: z.string(), role }),
  })
  .openapi("LoginResult");

export type LoginResult = z.infer<typeof loginResult>;
