import { z } from "@hono/zod-openapi";
import { paginationQuery } from "../../http/pagination";
import { envelope, instantOut, listEnvelope, role } from "../../schemas/common";

/** Users (CHANGELOG-v3.md §4 "Users and login"): every user now carries one `role`. */

export const user = z
  .object({
    id: z.uuid(),
    email: z.string(),
    name: z.string().nullable(),
    is_active: z.boolean(),
    role,
    created_at: instantOut,
    updated_at: instantOut,
  })
  .openapi("User", { description: "A user account. Never includes the password hash." });

export const userCreate = z
  .strictObject({
    email: z.string().min(1),
    password: z.string().min(1),
    name: z.string().nullable().optional(),
    role: role.optional().openapi({ description: "Defaults to `volunteer`." }),
  })
  .openapi("UserCreate");

export const userUpdate = z
  .strictObject({
    email: z.string().min(1).optional(),
    password: z.string().min(1).optional(),
    name: z.string().nullable().optional(),
    is_active: z.boolean().optional(),
    role: role.optional(),
  })
  .openapi("UserUpdate", { description: "Partial update; every field is optional." });

export type UserCreate = z.infer<typeof userCreate>;
export type UserUpdate = z.infer<typeof userUpdate>;

export const listUsersQuery = paginationQuery;
export const userList = listEnvelope(user);

export const userEnvelope = z.object({
  ...envelope(user).shape,
  meta: z.object({ id: z.uuid() }).openapi({ description: "The user id." }),
});
