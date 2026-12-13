import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../hono/env";
import { ok } from "../../hono/respond";
import { defineRoute } from "../../http/route";
import { envelope, errorEnvelope } from "../../schemas/common";
import { loginRequest, loginResult } from "./auth.schemas";
import { loginUser } from "./auth.service";

export const login = defineRoute({
  method: "post",
  path: "/v1/auth/login",
  tags: ["Auth"],
  operationId: "login",
  summary: "Log in",
  description:
    "Returns a JWT valid for `JWT_EXPIRES_IN` (default 8 hours). There is no refresh " +
    "endpoint. Rate limited to 10 requests per 15 minutes per IP.\n\n" +
    "The `401` is deliberately identical for an unknown email and a wrong password.",
  security: [],
  request: { body: { required: true, content: { "application/json": { schema: loginRequest } } } },
  responses: {
    200: {
      description: "Signed in.",
      content: { "application/json": { schema: envelope(loginResult) } },
    },
    401: {
      description: "INVALID_CREDENTIALS: unknown email or wrong password (identical bodies).",
      content: { "application/json": { schema: errorEnvelope } },
    },
    403: {
      description: "ACCOUNT_INACTIVE: right password, deactivated account.",
      content: { "application/json": { schema: errorEnvelope } },
    },
  },
});

export function registerAuthRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(login, async (c) => {
    const { email, password } = c.req.valid("json");
    return ok(c, await loginUser(c.var.db, email, password), "Signed in.");
  });
}
