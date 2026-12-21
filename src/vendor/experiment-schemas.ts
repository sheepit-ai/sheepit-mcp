/**
 * Zod schemas for the Experiment primitive — vendored from the Sheepit API
 * contract (`packages/shared/src/schemas/platform.ts`).
 *
 * Experiments are project-scoped A/B/n tests bound to one environment, with
 * weighted variants (exactly one control, weights summing to 100) and at
 * least one primary metric. The MCP `experiment_*` tools wrap the existing
 * `/v1/experiments` routes (all require a secret key — the route registers
 * `requireSecretKey` as an onRequest hook for the whole plugin):
 *   POST  /v1/experiments      → experiment_create (secret key + editor role)
 *   PATCH /v1/experiments/:id  → experiment_update (secret key + editor; draft-only)
 *   GET   /v1/experiments      → experiment_list   (secret key + viewer)
 *   GET   /v1/experiments/:id  → experiment_get    (secret key + viewer)
 *
 * The server is always the source of truth — mirror any API tightening here.
 * The cross-field invariants (one control, weights = 100, a primary metric,
 * environment belongs to project) are re-checked server-side and surface as
 * 400s, so this client only enforces the per-field shape.
 */

import { z } from "zod";
import { ruleConditionsSchema } from "./rule-conditions.js";

/** snake_case, 2-128 chars, no leading number — same as flag keys. */
const experimentKeyRegex = /^[a-z][a-z0-9_]{1,127}$/;

/**
 * Audience targeting (ANDed; `[]` = everyone), mirroring the API: at most 20 conditions, only the
 * fields the API accepts (plus `attributes.<key>`) (pinned to shared `EXPERIMENT_TARGETING_FIELDS` by
 * `experiment-schemas.contract.test.ts`), `user_group` refused. Draft-only on the server.
 */
export const EXPERIMENT_TARGETING_FIELDS = [
  "platform",
  "country",
  "app_version",
  "os_version",
] as const;

/** `attributes.<key>`: a server-synced user attribute. Mirrors shared `EXPERIMENT_ATTRIBUTE_FIELD`; the contract test pins source + flags. */
export const EXPERIMENT_ATTRIBUTE_FIELD =
  /^attributes\.(?!(?:__proto__|__defineGetter__|__defineSetter__|__lookupGetter__|__lookupSetter__|constructor|hasOwnProperty|isPrototypeOf|propertyIsEnumerable|toLocaleString|toString|valueOf|prototype)$)[A-Za-z0-9_][A-Za-z0-9_.-]{0,116}$/;

const experimentTargetingConditionsSchema = z
  .array(
    ruleConditionsSchema.element.extend({
      field: z.union([
        z.enum(EXPERIMENT_TARGETING_FIELDS),
        z.string().regex(EXPERIMENT_ATTRIBUTE_FIELD),
      ]),
    }),
  )
  .max(20);

/**
 * The one definition of a readable metric aggregation key: a bare `event_properties` key. Mirrors shared
 * `AGGREGATION_FIELD_NAME`; `experiment-schemas.contract.test.ts` pins the regex source and flags.
 */
export const AGGREGATION_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/;

/** Metric types that aggregate a per-member property and so need an `aggregation_field` (shared `FIELD_AGGREGATING_METRIC_TYPES`). */
export const FIELD_AGGREGATING_METRIC_TYPES: ReadonlySet<string> = new Set([
  "sum",
  "average",
  "share_above",
  "p50",
  "p75",
  "p95",
  "p99",
]);

/**
 * `segment_by` of `GET /v1/experiments/:id/results`: one enrolment-attribute key. Mirrors shared
 * `segmentBySchema` (`schemas/experiment-segment-by.ts`); pinned by `experiment-schemas.contract.test.ts`.
 */
export const segmentBySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_.:-]+$/);

/**
 * Every inference procedure a metric result can name. Mirrors shared `METRIC_INFERENCES`
 * (`api-contracts.ts`); pinned by `experiment-schemas.contract.test.ts`. Read only by that contract test today;
 * `experiment_results` renders and sanitises it.
 */
export const METRIC_INFERENCES = [
  "two_proportion_z",
  "welch_t",
  "ratio_delta",
  "percentile_exact",
  "none",
] as const;
export type MetricInference = (typeof METRIC_INFERENCES)[number];

export const EXPERIMENT_METRIC_TYPES = [
  "conversion",
  "count",
  "sum",
  "average",
  "p50",
  "p75",
  "p95",
  "p99",
  "share_above",
] as const;

export const AGGREGATION_FIELD_PREFIX = /^(event_properties|event_context)\./i;

/** True when a STORED key is one the results read path can look up (shared `isReadableAggregationField`). */
export function isReadableAggregationField(v: string): boolean {
  return !AGGREGATION_FIELD_PREFIX.test(v.trim()) && AGGREGATION_FIELD_NAME.test(v);
}

/** `aggregation_field` on a new experiment metric (shared `aggregationFieldSchema`, same messages). */
export const aggregationFieldSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((v) => !AGGREGATION_FIELD_PREFIX.test(v.trim()), {
    message:
      "aggregation_field must be the bare property key (e.g. `duration_ms`), not prefixed with `event_properties.` or `event_context.`",
  })
  .refine((v) => AGGREGATION_FIELD_NAME.test(v), {
    message:
      "aggregation_field must start with a letter or underscore and use only letters, digits, `_` and `.` (max 64 characters)",
  });

/**
 * Which identity randomises the subject (shared `bucketing_unit`): `user` follows the person across devices, `device`
 * is stable on one device and never follows the person. The server defaults to `user` on create and the PATCH route
 * accepts the field only while the experiment is a draft, like every other editable field.
 */
export const BUCKETING_UNITS = ["user", "device"] as const;
const bucketingUnitSchema = z.enum(BUCKETING_UNITS);

/**
 * Plan / horizon fields on create and draft PATCH (shared `experimentPlanFieldsSchema`, `schemas/experiment-plan.ts`).
 * Same accepted values as shared; the strict bounds (`> 0`, `< 1`) are `.refine`s here, because `.positive()` / `.gt()` /
 * `.lt()` advertise a boolean `exclusiveMinimum` that drops the whole tool from some clients (`registry.test.ts`).
 * `experiment-schemas.contract.test.ts` pins the key set and the boundary values against shared. `analysis_method`
 * omitted on create is written `sequential` by the API.
 */
export const EXPERIMENT_ANALYSIS_METHODS = ["fixed_horizon", "sequential"] as const;
export const experimentPlanFields = {
  target_n_per_arm: z.number().int().min(1).max(1_000_000_000).optional(),
  target_end_date: z.string().datetime({ offset: true }).optional(),
  min_runtime_days: z.number().int().min(0).max(365).optional(),
  target_mde_relative: z
    .number()
    .min(0)
    .max(100)
    .refine((v) => v > 0, { message: "Number must be greater than 0" })
    .optional(),
  target_power: z
    .number()
    .min(0)
    .max(1)
    .refine((v) => v > 0 && v < 1, { message: "Number must be greater than 0 and less than 1" })
    .optional(),
  analysis_method: z.enum(EXPERIMENT_ANALYSIS_METHODS).optional(),
} as const;

export const createExperimentSchema = z.object({
  ...experimentPlanFields,
  key: z.string().regex(experimentKeyRegex, {
    message:
      "Key must start with a lowercase letter, be 2–128 chars, use only lowercase letters, numbers, underscores",
  }),
  name: z.string().min(1).max(200),
  description: z.string().max(1000).optional(),
  hypothesis: z.string().max(2000).optional(),
  environment_id: z.string().uuid(),
  traffic_pct: z.number().int().min(1).max(100).default(10),
  // `.optional()` here too (the server's is `.default("user")`): an unsent unit stays absent and the API applies its default.
  bucketing_unit: bucketingUnitSchema.optional(),
  // `.optional()`, not the server's `.default([])`, on purpose: the tools compare the response with
  // what was SENT, so an unsent field must stay absent or every create against an API without
  // targeting support would warn.
  targeting_conditions: experimentTargetingConditionsSchema.optional(),
  variants: z
    .array(
      z.object({
        key: z.string().min(1).max(64),
        name: z.string().min(1).max(200),
        is_control: z.boolean().default(false),
        weight: z.number().int().min(1).max(100),
        payload: z.record(z.unknown()).default({}),
      }),
    )
    .min(2)
    .max(10),
  metrics: z
    .array(
      z
        .object({
          event_name: z.string().min(1).max(200),
          metric_type: z.enum(EXPERIMENT_METRIC_TYPES),
          aggregation_field: aggregationFieldSchema.optional(),
          /** `share_above` only (shared schema, same rule): the strict lower bound of the per-member total. */
          threshold: z.number().finite().nullable().optional(),
          is_primary: z.boolean().default(false),
          is_guardrail: z.boolean().default(false),
        })
        .superRefine((m, ctx) => {
          if (
            FIELD_AGGREGATING_METRIC_TYPES.has(m.metric_type) &&
            m.aggregation_field === undefined
          ) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["aggregation_field"],
              message: `aggregation_field is required for metric_type ${m.metric_type}`,
            });
          }
          if (
            m.metric_type === "share_above" &&
            (m.threshold === undefined || m.threshold === null)
          ) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["threshold"],
              message: "threshold is required for metric_type share_above",
            });
          }
          if (
            m.metric_type !== "share_above" &&
            m.threshold !== undefined &&
            m.threshold !== null
          ) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["threshold"],
              message: "threshold is only allowed for metric_type share_above",
            });
          }
        }),
    )
    .min(1)
    .max(20),
});

export const updateExperimentSchema = z.object({
  ...experimentPlanFields,
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(1000).optional(),
  hypothesis: z.string().max(2000).optional(),
  traffic_pct: z.number().int().min(1).max(100).optional(),
  bucketing_unit: bucketingUnitSchema.optional(),
  targeting_conditions: experimentTargetingConditionsSchema.optional(),
});

export const experimentListQuerySchema = z.object({
  status: z.enum(["draft", "running", "paused", "completed", "archived"]).optional(),
  search: z.string().max(200).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type CreateExperimentInput = z.infer<typeof createExperimentSchema>;
export type UpdateExperimentInput = z.infer<typeof updateExperimentSchema>;

const MAX_VALUE_DEPTH = 64;

/** Why a binding value is refused (a NUL anywhere in a string or key, or nesting past the cap), else null. */
function valueProblem(v: unknown, depth = 0): string | null {
  if (depth > MAX_VALUE_DEPTH) return `nested deeper than ${MAX_VALUE_DEPTH} levels`;
  if (typeof v === "string")
    return v.includes("\u0000") ? "contains a NUL (\\u0000) character" : null;
  if (Array.isArray(v)) {
    for (const x of v) {
      const p = valueProblem(x, depth + 1);
      if (p) return p;
    }
    return null;
  }
  if (v !== null && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if (k.includes("\u0000")) return "contains a NUL (\\u0000) character";
      const p = valueProblem(x, depth + 1);
      if (p) return p;
    }
  }
  return null;
}

/**
 * `experiment_flag_list` returns `variant_id` (and, when set, `contains_invisible_chars` and `variant_key_altered`)
 * beside `variant_key`, and the agent is told to copy `values` from it. All are declared so the advertised tools/list
 * schema accepts a verbatim copy (an object schema without them advertises `additionalProperties: false`), and the
 * transform below drops them so they are never forwarded to the API. A `variant_key_altered: true` entry is REFUSED:
 * its `variant_key` had characters replaced for display, so sending it would name a variant that does not exist.
 */
const experimentFlagVariantValueSchema = z
  .object({
    variant_id: z.string().max(128).optional().describe("Echoed by experiment_flag_list; ignored."),
    contains_invisible_chars: z
      .boolean()
      .optional()
      .describe("Set by experiment_flag_list on a value with invisible characters; ignored."),
    variant_key_altered: z
      .boolean()
      .optional()
      .describe(
        "Set by experiment_flag_list when the listed variant_key was altered for display; an entry with true is refused.",
      ),
    variant_key: z
      .string({
        invalid_type_error:
          "variant_key must be a non-empty string (a listed entry with variant_key null cannot be sent back; fix or drop that entry)",
      })
      .min(1)
      .max(128),
    value: z.unknown().superRefine((v, ctx) => {
      const problem = valueProblem(v);
      if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `value ${problem}` });
    }),
  })
  .superRefine((v, ctx) => {
    if (v.variant_key_altered === true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["variant_key"],
        message:
          "this entry was listed with variant_key_altered: true, so its variant_key is not the real key. The real key cannot be recovered through this MCP (experiment_get strips the same characters); read it in the Sheepit dashboard or the API and send that, or drop the entry",
      });
    }
  })
  .transform((v) => ({ variant_key: v.variant_key, value: v.value }));

/**
 * Experiment↔flag control bindings (`/v1/experiments/:id/flags`), vendored from
 * `packages/shared/src/schemas/oec.ts`. `value` is any JSON (`false` / `0` / `""` / `null` are
 * valid flag values), so it stays `z.unknown()`.
 */
export const bindExperimentFlagSchema = z
  .object({
    flag_id: z.string().uuid(),
    precedence: z.number().finite().int().min(0).max(9999).optional(),
    values: z.array(experimentFlagVariantValueSchema).min(1).max(50),
  })
  .strict();

export const updateExperimentFlagBodySchema = z
  .object({
    precedence: z.number().finite().int().min(0).max(9999).optional(),
    values: z.array(experimentFlagVariantValueSchema).min(1).max(50).optional(),
  })
  .strict();

const powerEventRefSchema = z
  .object({
    event_name: z.string().min(1).max(200),
    aggregation_field: aggregationFieldSchema.optional(),
  })
  .strict();
const powerEventSchema = z.object({ event_name: z.string().min(1).max(200) });
const powerAudienceConditionSchema = z
  .object({
    field: z.enum(EXPERIMENT_TARGETING_FIELDS),
    op: z.enum(["eq", "neq", "in", "not_in"]),
    values: z
      .array(z.union([z.string().max(1024), z.number(), z.boolean()]))
      .min(1)
      .max(100),
  })
  .strict()
  .refine((c) => !(c.op === "eq" || c.op === "neq") || c.values.length === 1, {
    message: "eq / neq take exactly one value; use in / not_in for several",
  });

/**
 * Body of `POST /v1/experiments/power` (shared `experimentPowerSchema`, `schemas/experiment-power.ts`). Every key is
 * strict, as on the API. `mde_relative > 0` is a `.refine` here for the same `exclusiveMinimum` reason as the plan
 * fields; `experiment-schemas.contract.test.ts` pins the key set and boundary values against shared.
 */
export const experimentPowerSchema = z
  .object({
    metric: z.discriminatedUnion("type", [
      powerEventSchema.extend({ type: z.literal("conversion") }).strict(),
      powerEventSchema.extend({ type: z.literal("count") }).strict(),
      powerEventSchema
        .extend({ type: z.literal("sum"), aggregation_field: aggregationFieldSchema })
        .strict(),
      z
        .object({
          type: z.literal("ratio"),
          numerator: powerEventRefSchema,
          denominator: powerEventRefSchema,
        })
        .strict(),
    ]),
    audience: z.array(powerAudienceConditionSchema).max(20).default([]),
    lookback_days: z.number().int().min(7).max(56).default(28),
    mde_relative: z
      .number()
      .min(0)
      .max(10)
      .refine((v) => v > 0, { message: "Number must be greater than 0" })
      .optional(),
    power: z.number().min(0.5).max(0.99).default(0.8),
    alpha: z.number().min(0.001).max(0.2).default(0.05),
    allocation_ratio: z.number().min(0.1).max(10).default(1),
    traffic_pct: z.number().int().min(1).max(100).default(100),
    weeks: z.number().int().min(1).max(12).default(8),
    analysis_method: z.enum(["fixed", "sequential"]).default("sequential"),
    arms: z.number().int().min(2).max(10).default(2),
  })
  .strict();
