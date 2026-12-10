/**
 * Rule create / update / list — the `/v1/rules` request contract.
 *
 * Vendored from the Sheepit API contract (names match the API's own:
 * `createProjectRuleSchema`, `updateProjectRuleSchema`, `ruleListQuerySchema`,
 * `ruleFlagValueInputSchema`). A Rule is one set of conditions that
 * serves a value for each of 1..100 flags; for one flag, the first enabled Rule
 * (by `sort_order`, then `created_at`, then `id`) whose conditions match wins.
 */

import { z } from "zod";
import { ruleConditionsSchema } from "./rule-conditions.js";

/** Rules with this name prefix are per-user pins owned by the admin tool. */
export const RESERVED_RULE_NAME_PREFIX = "admin-override:";

/** Any JSON value except `null`. The API checks it against the flag's
 *  `value_type` (boolean / finite number / string / json). */
export const ruleFlagValueSchema = z.union([
  z.boolean(),
  z.number().finite(),
  z.string(),
  z.array(z.unknown()),
  z.record(z.unknown()),
]);

const ruleNameSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((n) => !n.startsWith(RESERVED_RULE_NAME_PREFIX), {
    message: `Rule names may not start with "${RESERVED_RULE_NAME_PREFIX}".`,
  });

/** One `{flag_id, value}` entry of a Rule's `flags`. */
export const ruleFlagValueInputSchema = z.object({
  flag_id: z.string().uuid(),
  value: ruleFlagValueSchema,
});

const ruleFlagsSchema = z
  .array(ruleFlagValueInputSchema)
  .min(1)
  .max(100)
  .refine((flags) => new Set(flags.map((f) => f.flag_id)).size === flags.length, {
    message: "Each flag may appear only once in a Rule.",
  });

export const createProjectRuleSchema = z.object({
  name: ruleNameSchema,
  environment_id: z.string().uuid().nullable().optional(),
  conditions: ruleConditionsSchema.optional(),
  enabled: z.boolean().optional(),
  requires_verified_identity: z.boolean().optional(),
  sort_order: z.number().int().min(0).optional(),
  flags: ruleFlagsSchema,
});

export const updateProjectRuleSchema = createProjectRuleSchema
  .partial()
  .refine((body) => Object.values(body).some((v) => v !== undefined), {
    message: "At least one field is required.",
  });

export const ruleListQuerySchema = z.object({
  environment_id: z.string().uuid().optional(),
  flag_id: z.string().uuid().optional(),
});

export type CreateProjectRuleInput = z.infer<typeof createProjectRuleSchema>;
export type UpdateProjectRuleInput = z.infer<typeof updateProjectRuleSchema>;
