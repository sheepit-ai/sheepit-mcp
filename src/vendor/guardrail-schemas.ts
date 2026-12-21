/**
 * Input schemas for the guardrail tools, vendored from the Sheepit API contract
 * (`packages/shared/src/schemas/guardrails.ts`):
 *   PUT /v1/experiments/:id/guardrails   → experiment_guardrails_set (`putExperimentGuardrailsSchema`)
 *   GET /v1/guardrail-policies           → guardrail_policy_get (`getGuardrailPoliciesQuerySchema`)
 *   GET /v1/guardrail-exceptions         → guardrail_exception_list (`listGuardrailExceptionsQuerySchema`)
 * There is no schema for approve, deny or the policy PUT: those routes need a human admin session and the MCP has no tool for them.
 */

import { z } from "zod";

const direction = z.enum(["higher_is_better", "lower_is_better"]);
const action = z.enum(["none", "pause", "rollback"]);
/** A threshold: finite, 0 to 10. */
const threshold = z.number().min(0).max(10).finite();

export const experimentGuardrailsSetInputSchema = z
  .object({
    id: z.string().uuid().describe("Experiment UUID."),
    metrics: z
      .array(
        z
          .object({
            metric_id: z.string().min(1).max(64),
            is_guardrail: z.boolean().optional(),
            direction: direction.nullable().optional(),
            alert_threshold: threshold.nullable().optional(),
            action_threshold: threshold.nullable().optional(),
            action: action.nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
    reason: z.string().min(1).max(1_000).optional(),
  })
  .strict()
  .refine((b) => new Set(b.metrics.map((m) => m.metric_id)).size === b.metrics.length, {
    message: "metric_id must be unique",
    path: ["metrics"],
  });

export const guardrailPolicyGetInputSchema = z
  .object({
    environment_id: z.string().uuid().describe("Environment UUID (from environment_list)."),
  })
  .strict();

export const guardrailExceptionListInputSchema = z
  .object({
    status: z.enum(["pending", "approved", "denied", "withdrawn", "expired"]).optional(),
    environment_id: z.string().uuid().optional(),
    subject_id: z.string().min(1).max(64).optional(),
    cursor: z.string().min(1).max(256).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();
