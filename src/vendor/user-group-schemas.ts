/**
 * Zod schemas for the UserGroup primitive — vendored from the Sheepit API
 * contract.
 *
 * UserGroups are project-scoped, named collections of users referenced from
 * flag rules / campaign audiences / cohort matchers via the
 * `{field: "user_group", op: "in", values: ["<key>"]}` condition shape.
 */

import { z } from "zod";

/** Same regex as flag keys: snake_case, 2-128 chars, no leading number. */
const groupKeyRegex = /^[a-z][a-z0-9_]{1,127}$/;

export const userGroupKeySchema = z.string().regex(groupKeyRegex, {
  message:
    "Group key must start with a lowercase letter, be 2–128 chars, use only lowercase letters, numbers, underscores.",
});

/**
 * Keys owned by Sheepit (system-managed groups, `user_groups.system_kind`).
 * Customers cannot create them; the API refuses edits to the real row with
 * 409 GROUP_SYSTEM_MANAGED. Mirrors packages/shared/src/schemas/user-groups.ts.
 */
export const RESERVED_USER_GROUP_KEYS = ["employees"] as const;

export const createUserGroupSchema = z.object({
  key: userGroupKeySchema.refine(
    (k) => !(RESERVED_USER_GROUP_KEYS as readonly string[]).includes(k),
    {
      message: "Managed by Sheepit (employees).",
    },
  ),
  name: z.string().min(1).max(200),
  description: z.string().max(1000).optional(),
});

export const updateUserGroupSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(1000).optional(),
  /** Pass `true` to archive (soft-delete), `false` to restore. */
  archived: z.boolean().optional(),
});

export const userGroupListQuerySchema = z.object({
  search: z.string().max(200).optional(),
  /** Default false — list excludes archived groups. */
  include_archived: z.coerce.boolean().optional().default(false),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const addUserGroupMemberSchema = z
  .object({
    user_id: z.string().uuid().optional(),
    /** Convenience: lookup by email. Server resolves to user_id and 4xxs if
     *  the email matches no user in the project's reach. */
    email: z.string().email().max(320).optional(),
    /** The value the customer's app passed to the SDK's `identify(userId:)`.
     *  Free text on purpose — it is the CUSTOMER's id space, and it is the
     *  string the flag evaluator compares against, so anything rejected here
     *  is a device that can never be targeted by a group rule. */
    identified_user_id: z.string().min(1).max(256).optional(),
  })
  .refine(
    (v) => [v.user_id, v.email, v.identified_user_id].filter((x) => x !== undefined).length === 1,
    { message: "Provide exactly one of user_id, email or identified_user_id." },
  );

export const userGroupMemberListQuerySchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type CreateUserGroupInput = z.infer<typeof createUserGroupSchema>;
export type UpdateUserGroupInput = z.infer<typeof updateUserGroupSchema>;
export type AddUserGroupMemberInput = z.infer<typeof addUserGroupMemberSchema>;

/**
 * Reserved condition field name. When a Rule / Rollout / Campaign audience
 * condition has this field, the evaluator dispatches to group-membership
 * matching instead of profile-attribute matching. Operators supported:
 * `in` / `not_in` / `eq` / `neq`.
 */
export const USER_GROUP_CONDITION_FIELD = "user_group" as const;

/** Operators meaningful for user_group conditions. */
export const USER_GROUP_CONDITION_OPS = ["in", "not_in", "eq", "neq"] as const;
