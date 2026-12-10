/** Vendored query-DSL building blocks: filters, version ordering, time range and interval. Mirrors `packages/shared/src/insights/query-filters.ts` + `query-time.ts`; aggregator: `insights-query.ts`. */
import { z } from "zod";

// ── Filters ────────────────────────────────────────────────────────────

export const filterOpSchema = z.enum([
  "eq",
  "neq",
  "in",
  "not_in",
  "contains",
  "not_contains",
  "gt",
  "gte",
  "lt",
  "lte",
  "is_null",
  "is_not_null",
]);
export type FilterOp = z.infer<typeof filterOpSchema>;

/**
 * One predicate against an event column or property.
 *
 *   - `field` is either a top-level column name (`event_name`, `device_id`,
 *     `user_id`, `platform`, etc.) or a JSON path into `event_properties` /
 *     `event_context` using dot notation (`event_properties.outcome`,
 *     `event_context.attribution.utm_source`). The query builder maps this
 *     safely — no raw SQL injection.
 *   - `value` types match the operator. `is_null`/`is_not_null` ignore it.
 */
export const OPS_WITHOUT_VALUE: ReadonlySet<FilterOp> = new Set<FilterOp>([
  "is_null",
  "is_not_null",
]);
export const OPS_TAKING_LIST: ReadonlySet<FilterOp> = new Set<FilterOp>(["in", "not_in"]);
export const OPS_TAKING_STRING: ReadonlySet<FilterOp> = new Set<FilterOp>([
  "contains",
  "not_contains",
]);
export const OPS_TAKING_NUMBER: ReadonlySet<FilterOp> = new Set<FilterOp>([
  "gt",
  "gte",
  "lt",
  "lte",
]);
export const OPS_TAKING_SCALAR: ReadonlySet<FilterOp> = new Set<FilterOp>(["eq", "neq"]);

// ── Version-ordering (vendored subset of `packages/shared/src/versions/
// version-order.ts` — only what `queryFilterSchema`'s ordered-operand refine
// below needs; the comparator/JSON-path-guard/SQL-side helpers there have no
// client-side use). Keep in sync with that file. ────────────────────────

const VERSION_QUERY_FIELDS: ReadonlySet<string> = new Set([
  "app_version",
  "os_version",
  "sdk_version",
]);
const VERSION_QUERY_JSON_PATHS: ReadonlySet<string> = new Set([
  "event_context.app.version",
  "event_context.sdk.version",
  "event_context.device.os_version",
]);
const VERSION_RE = /^[0-9]{1,6}(\.[0-9]{1,6}){0,7}$/;
const MAX_VERSION_COMPONENT_VALUE = 999999;

function isVersionQueryField(field: string): boolean {
  return VERSION_QUERY_FIELDS.has(field) || VERSION_QUERY_JSON_PATHS.has(field);
}

/** Comparable iff `parseComparableVersion` would return non-null — see that
 *  function's doc comment in `version-order.ts` for the exact spec. */
function isComparableVersion(input: string | number): boolean {
  if (typeof input === "number") {
    return Number.isInteger(input) && input >= 0 && input <= MAX_VERSION_COMPONENT_VALUE;
  }
  return typeof input === "string" && VERSION_RE.test(input);
}

export const queryFilterSchema = z
  .object({
    field: z.string().min(1).max(120),
    op: filterOpSchema,
    value: z
      .union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.array(z.number())])
      .optional(),
  })
  .superRefine((filter, ctx) => {
    const { op, value } = filter;

    if (OPS_WITHOUT_VALUE.has(op)) return;

    if (OPS_TAKING_LIST.has(op)) {
      if (!Array.isArray(value)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["value"],
          message: `Operator "${op}" requires an array of values.`,
        });
      }
      return;
    }

    if (OPS_TAKING_STRING.has(op)) {
      if (typeof value !== "string") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["value"],
          message: `Operator "${op}" requires a string value.`,
        });
      }
      return;
    }

    if (OPS_TAKING_NUMBER.has(op)) {
      // Ordered comparison on a version field (app_version/os_version/
      // sdk_version, or one of the three allowlisted event_context version
      // paths — see isVersionQueryField) accepts a comparable-version
      // STRING too, not only a number — see the correctness design
      // (Docs/Technical), §3.2 / G7.
      if (isVersionQueryField(filter.field)) {
        const comparable =
          (typeof value === "number" || typeof value === "string") && isComparableVersion(value);
        if (!comparable) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["value"],
            message: `Operator "${op}" on "${filter.field}" requires a comparable version (1–8 dot-separated numeric components).`,
          });
        }
        return;
      }
      if (typeof value !== "number" || !Number.isFinite(value)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["value"],
          message: `Operator "${op}" requires a numeric value.`,
        });
      }
      return;
    }

    if (value === undefined || value === null || Array.isArray(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value"],
        message: `Operator "${op}" requires a single string, number, or boolean value.`,
      });
    }
  });
export type QueryFilter = z.infer<typeof queryFilterSchema>;

// ── Time range ─────────────────────────────────────────────────────────

/**
 * Relative-window presets. Mirrors `relativeRangeSchema` in
 * `packages/shared/src/insights/query-time.ts` — read that file for the full
 * spec; the short version:
 *
 *   - CALENDAR presets — `"today"`, `"yesterday"`, `"7d"`, `"30d"`, `"90d"`.
 *     Resolved server-side by LOCAL-CALENDAR arithmetic in the project
 *     timezone, so "last 30 days" is exactly 30 local days across a DST
 *     transition (`interval '1 day'` is not `interval '24 hours'`).
 *   - ROLLING presets — `"1h"` and the legacy `"24h"`. Exactly `now − N`.
 *
 * 🔴 `"24h"` is LEGACY (founder decision, 2026-09-23: a rolling 24-hour
 * window cannot be a DAU, because a DAU is a count over a COMPLETE local
 * day) and is absent from the web range picker — but it stays valid ON THE
 * WIRE forever so widgets and layouts already saved with it keep resolving.
 * Never narrow this enum: a widget the dashboard saved is read back through
 * MCP, and a narrower vendored enum would fail its own schema on a query the
 * API accepts.
 */
export const relativeRangeSchema = z.enum(["1h", "24h", "today", "yesterday", "7d", "30d", "90d"]);
export type RelativeRange = z.infer<typeof relativeRangeSchema>;

/**
 * Either a relative window expressed as a "last N period" preset, OR an
 * absolute ISO range. The server resolves relative windows to absolute
 * timestamps at query time.
 */
export const timeRangeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("relative"),
    last: relativeRangeSchema,
  }),
  z.object({
    kind: z.literal("absolute"),
    fromIso: z.string().datetime(),
    toIso: z.string().datetime(),
  }),
]);
export type TimeRange = z.infer<typeof timeRangeSchema>;

/**
 * Bucket grain. `"total"` is not a grain: it asks for ONE bucket spanning the
 * whole resolved range — the only correct way to get a whole-window distinct
 * count, since `COUNT(DISTINCT …)` per bucket is not summable. Mirrored here
 * because the dashboard saves widgets with it and MCP reads those back.
 */
export const intervalSchema = z.enum(["minute", "hour", "day", "week", "total"]);
export type QueryInterval = z.infer<typeof intervalSchema>;
