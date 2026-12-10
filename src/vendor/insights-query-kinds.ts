/** Vendored per-kind query schemas (timeseries, funnel, retention, numeric_property, ratio). Mirrors `packages/shared/src/insights/query-kinds*.ts`; aggregator: `insights-query.ts`. */
import { z } from "zod";
import { queryFilterSchema, timeRangeSchema, intervalSchema } from "./insights-query-base.js";

// ── Query: timeseries ──────────────────────────────────────────────────

/** Longest `value.field` / `breakdownProperty` of `numeric_property`, `ratio` and `timeseries`; mirrors shared (147 = `experiment_variant:` + a 128-char key). */
export const NUMERIC_PROPERTY_FIELD_MAX = 200;

/**
 * Timeseries: count events grouped by time bucket. Optionally split by a
 * single property (breakdown) into multiple series.
 *
 * Examples:
 *   - "page views per day for the last 7d"     → event=$page_view, interval=day
 *   - "errors per hour split by browser"        → event=$error, interval=hour, breakdown=browser
 *   - "module_started per day, course=foo only" → filters=[{field:"event_properties.course_slug", op:"eq", value:"foo"}]
 */
export const timeseriesQuerySchema = z.object({
  kind: z.literal("timeseries"),
  event: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[$a-zA-Z][a-zA-Z0-9_]*$/, "Invalid event name"),
  filters: z.array(queryFilterSchema).max(20).default([]),
  /** Optional property name to split into series, one per distinct value.
   * Uncapped unless `breakdownLimit` is set. */
  breakdownProperty: z.string().min(1).max(NUMERIC_PROPERTY_FIELD_MAX).optional(),
  /** Keep only the `breakdownLimit` values with the largest summed
   * per-bucket value (ties by label) and merge the rest into ONE "(other)"
   * series, re-counted rather than summed for `count_distinct`. Ignored
   * without `breakdownProperty`. Opt-in, because ranking by volume would
   * merge the newest, lowest-volume release of an `app_version` breakdown
   * into "(other)" — exactly the series release health exists to show. */
  breakdownLimit: z.number().int().min(1).max(50).optional(),
  interval: intervalSchema,
  range: timeRangeSchema,
  /** Aggregation: count rows OR count distinct values of a property
   * (e.g. distinct devices via `count_distinct: "device_id"`). For unique
   * USERS use the synthetic field `"subject"` (`COALESCE(user_id,
   * anonymous_id)`): `user_id` alone misses anonymous traffic, and
   * `anonymous_id` alone over-counts every signed-in user whose SDK `reset()`
   * minted a fresh anonymous id. */
  aggregation: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("count") }),
      z.object({ kind: z.literal("count_distinct"), field: z.string().min(1).max(120) }),
    ])
    .default({ kind: "count" }),
  /**
   * Clamp the resolved window's END to the last COMPLETE local day (founder
   * decision, 2026-09-23: "a partial day NEVER enters a mean, a total, or a
   * comparison").
   *
   * This is what makes MAU expressible in ONE request: `interval: "total"` +
   * `completeDaysOnly: true` over a `"30d"` range is the distinct count across
   * the 30 complete local days ending yesterday.
   *
   * Mirrors `timeseriesQuerySchema` in
   * `packages/shared/src/insights/query-kinds.ts` — a widget the dashboard
   * saves with it is read back through MCP, so a vendored schema missing the
   * field would fail its own parse on a query the API accepts.
   *
   * 🔴 `.optional()`, never `.default(false)` — `z.infer` yields the OUTPUT
   * type, so a default makes the property REQUIRED on every
   * `TimeseriesQuery` literal and breaks `dashboard-templates.ts`.
   * Absent === false; read it as `q.completeDaysOnly === true`.
   */
  completeDaysOnly: z.boolean().optional(),
  /** Mirrors the shared field: trims the window to WHOLE buckets of
   *  `interval` on both edges, so a weekly chart never ends on a partial week.
   *  Refused (400) when no whole bucket is left. A server older than it
   *  ignores it. Absent === false. */
  completePeriodsOnly: z.boolean().optional(),
});
export type TimeseriesQuery = z.infer<typeof timeseriesQuerySchema>;

// ── Query: funnel ──────────────────────────────────────────────────────

export const funnelInsightsQuerySchema = z.object({
  kind: z.literal("funnel"),
  steps: z
    .array(
      z
        .string()
        .min(1)
        .max(128)
        .regex(/^\$?[a-zA-Z][a-zA-Z0-9_]*$/, "Invalid event name"),
    )
    .min(2)
    .max(10),
  /**
   * Conversion window — `{number}{d|h|m}` e.g. `"7d"`, `"24h"`, `"30m"`.
   * Defaults to `"7d"`.
   */
  conversionWindow: z
    .string()
    .regex(/^\d+(d|h|m)$/)
    .default("7d"),
  range: timeRangeSchema,
  filters: z.array(queryFilterSchema).max(20).default([]),
});
export type FunnelInsightsQuery = z.infer<typeof funnelInsightsQuerySchema>;

// ── Query: retention ───────────────────────────────────────────────────

export const retentionInsightsQuerySchema = z.object({
  kind: z.literal("retention"),
  cohortEvent: z
    .string()
    .min(1)
    .max(128)
    .regex(/^\$?[a-zA-Z][a-zA-Z0-9_]*$/, "Invalid event name"),
  returnEvent: z
    .string()
    .min(1)
    .max(128)
    .regex(/^\$?[a-zA-Z][a-zA-Z0-9_]*$/, "Invalid event name"),
  interval: z.enum(["day", "week"]).default("week"),
  range: timeRangeSchema,
  filters: z.array(queryFilterSchema).max(10).default([]),
  /** Mirrors the shared field — see `TimeseriesQuery.completePeriodsOnly`. */
  completePeriodsOnly: z.boolean().optional(),
});
export type RetentionInsightsQuery = z.infer<typeof retentionInsightsQuerySchema>;

// ── Query: numeric_property ────────────────────────────────────────────

/** Mirrors shared `numericPropertyStatSchema`. Percentiles are continuous
 *  (interpolated) and DESCRIPTIVE only — no interval, no significance. */
export const numericPropertyStatSchema = z.enum(["sum", "avg", "p50", "p75", "p90", "p95", "p99"]);
export type NumericPropertyStat = z.infer<typeof numericPropertyStatSchema>;

/** Mirrors shared `numericPropertyQuerySchema`. `value` is what is measured per
 *  event; `unit` is what the statistic is taken across (raw events, or members
 *  after each member is first reduced to Σ(field) / its event count). */
export const numericPropertyQuerySchema = timeseriesQuerySchema
  .pick({
    event: true,
    filters: true,
    breakdownLimit: true,
    interval: true,
    range: true,
    completeDaysOnly: true,
    completePeriodsOnly: true,
  })
  .extend({
    kind: z.literal("numeric_property"),
    value: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("event_count") }).strict(),
      z
        .object({
          kind: z.literal("property"),
          field: z
            .string()
            .min(1)
            .max(NUMERIC_PROPERTY_FIELD_MAX)
            .regex(
              /^event_(properties|context)\./,
              "Must be an event_properties.* or event_context.* path",
            ),
        })
        .strict(),
    ]),
    stat: numericPropertyStatSchema,
    unit: z.enum(["event", "subject"]),
    breakdownProperty: z.string().min(1).max(NUMERIC_PROPERTY_FIELD_MAX).optional(),
  })
  .strict();
export type NumericPropertyQuery = z.infer<typeof numericPropertyQuerySchema>;

/** Why a schema-valid `numeric_property` query is still refused, or `null`. */
export function numericPropertyCombinationError(
  q: Pick<NumericPropertyQuery, "value" | "unit">,
): string | null {
  return q.value.kind === "event_count" && q.unit === "event"
    ? 'value "event_count" with unit "event" is degenerate (every event counts 1); use unit "subject" for events per member, or a "property" value.'
    : null;
}

// ── Query: ratio ───────────────────────────────────────────────────────

/** Mirrors shared `ratioQuerySchema`: numerator events (count or Σ of a numeric
 *  property) per DISTINCT SUBJECT of the denominator events, per bucket. The
 *  denominator is always `COUNT(DISTINCT subject)` and is not summable across
 *  buckets; `denominator.event` absent = any event. */
export const ratioQuerySchema = timeseriesQuerySchema
  .pick({
    filters: true,
    breakdownLimit: true,
    interval: true,
    range: true,
    completeDaysOnly: true,
    completePeriodsOnly: true,
  })
  .extend({
    kind: z.literal("ratio"),
    numerator: z
      .object({
        event: timeseriesQuerySchema.shape.event,
        filters: z.array(queryFilterSchema).max(20).default([]),
        value: numericPropertyQuerySchema.shape.value,
      })
      .strict(),
    denominator: z
      .object({
        event: timeseriesQuerySchema.shape.event.optional(),
        filters: z.array(queryFilterSchema).max(20).default([]),
      })
      .strict(),
    breakdownProperty: z.string().min(1).max(NUMERIC_PROPERTY_FIELD_MAX).optional(),
  })
  .strict();
export type RatioQuery = z.infer<typeof ratioQuerySchema>;
