import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../hono/env";
import { created, list, noContent, ok } from "../../hono/respond";
import { defineRoute } from "../../http/route";
import { errorEnvelope, idParam } from "../../schemas/common";
import { listUsersQuery, userCreate, userEnvelope, userList, userUpdate } from "./users.schemas";
import { createUser, deleteUser, listUsers, updateUser } from "./users.service";

const tags = ["Users"];
const json = <T>(schema: T) => ({ "application/json": { schema } });
const error = (description: string) => ({ description, content: json(errorEnvelope) });

export const listUsersRoute = defineRoute({
  method: "get",
  path: "/v1/users",
  role: "admin",
  tags,
  operationId: "listUsers",
  summary: "List users",
  description: "Newest first. Paginated: follow `meta.next_cursor` until it is null.",
  request: { query: listUsersQuery },
  responses: { 200: { description: "A page of users.", content: json(userList) } },
});

export const createUserRoute = defineRoute({
  method: "post",
  path: "/v1/users",
  role: "admin",
  tags,
  operationId: "createUser",
  summary: "Create a user",
  description: "`role` defaults to `volunteer`. `meta.id` is the new user id.",
  request: { body: { required: true, content: json(userCreate) } },
  responses: {
    201: { description: "Created.", content: json(userEnvelope) },
    409: error("USER_EMAIL_TAKEN"),
  },
});

export const updateUserRoute = defineRoute({
  method: "patch",
  path: "/v1/users/{id}",
  role: "admin",
  tags,
  operationId: "updateUser",
  summary: "Update a user",
  description:
    "Partial update, including `role`. A change takes effect at the user's next login: " +
    "a token already issued keeps its role until it expires.",
  request: { params: idParam, body: { required: true, content: json(userUpdate) } },
  responses: {
    200: { description: "Updated.", content: json(userEnvelope) },
    404: error("USER_NOT_FOUND"),
    409: error("USER_EMAIL_TAKEN"),
  },
});

export const deleteUserRoute = defineRoute({
  method: "delete",
  path: "/v1/users/{id}",
  role: "admin",
  tags,
  operationId: "deleteUser",
  summary: "Delete a user",
  description: "Also deletes the user's upload records.",
  request: { params: idParam },
  responses: { 204: { description: "Deleted." }, 404: error("USER_NOT_FOUND") },
});

export function registerUserRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listUsersRoute, async (c) => {
    const { limit, cursor } = c.req.valid("query");
    const { rows, next_cursor } = await listUsers(c.var.db, { limit, cursor });
    return list(c, rows, { next_cursor }, "Retrieved users.");
  });

  app.openapi(createUserRoute, async (c) => {
    const user = await createUser(c.var.db, c.req.valid("json"));
    return created(c, user, "User created.", { id: user.id });
  });

  app.openapi(updateUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const user = await updateUser(c.var.db, id, c.req.valid("json"));
    return ok(c, user, "User updated.", { id });
  });

  app.openapi(deleteUserRoute, async (c) => {
    await deleteUser(c.var.db, c.req.valid("param").id);
    return noContent(c);
  });
}
