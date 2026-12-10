/** Vendored `compare` query kind: schema, combination refusal and result shapes. Mirrors `packages/shared/src/insights/query-kinds-compare.ts` + `query-results-compare.ts`; aggregator: `insights-query.ts`. */
import { z } from "zod";
import {
  NUMERIC_PROPERTY_FIELD_MAX,
  numericPropertyCombinationError,
  numericPropertyQuerySchema,
  ratioQuerySchema,
  timeseriesQuerySchema,
} from "./insights-query-kinds.js";
import type { QueryInterval } from "./insights-query-base.js";
import type { ExperimentVariantDiagnostics } from "./insights-query-results.js";

/**
 * Compare: the same metric in two arms, one whole-window estimate of the difference with an interval, and a
 * per-bucket difference series. The `compare` query kind; result: `query-results-compare.ts`; executor:
 * `apps/api/src/lib/insights-compare-query.ts`. Vendored mirror of `packages/shared/src/insights/query-kinds-compare.ts`: keep verbatim, `insights-query.contract.test.ts` compares them.
 *
 * `base` is a `timeseries`, `numeric_property` or `ratio` query whose `breakdownProperty` is REQUIRED: its
 * values are the arms, `control` and `treatment` name two of them (a property value such as `ios` / `web`, or a
 * variant of an `experiment_variant:<key>` breakdown). `base.breakdownLimit` is ignored: an arm may not fall
 * into `(other)`.
 *
 * 🔴 Two statements share one `range`. The per-bucket `deltaSeries` is the base query's own series (it
 * follows `base.interval`, partial buckets included). The headline `window` is its own pass over the whole
 * COMPLETE local days of the range (a partial day never enters it, `no_complete_days` otherwise), where every
 * arm's members are recounted, never summed across buckets. Statistics reuse the experiment engine's tests.
 * A difference is `method: "experiment"` only for the two designed arms of an `experiment_variant:<key>`
 * breakdown; anything else is `"observational"` and says why in `confounds`.
 *
 * Refused (`compareCombinationError`, a 400 and a widget-write refusal): no breakdown, `control === treatment`,
 * and a `numeric_property` base that is not `sum` / `avg` per member (a percentile or a per-event statistic has
 * no interval here). Too little data is not a 400: the result carries `window.refusal` instead of an interval.
 */
export const compareQuerySchema = z
  .object({
    kind: z.literal("compare"),
    base: z.discriminatedUnion("kind", [
      timeseriesQuerySchema,
      numericPropertyQuerySchema,
      ratioQuerySchema,
    ]),
    control: z.string().min(1).max(NUMERIC_PROPERTY_FIELD_MAX),
    treatment: z.string().min(1).max(NUMERIC_PROPERTY_FIELD_MAX),
    confidence: z.number().min(0.8).max(0.999).default(0.95),
  })
  .strict();
export type CompareQuery = z.infer<typeof compareQuerySchema>;

/** The `events_raw` columns that are not text (uuid / numeric): their breakdown labels are casts, so an
 *  arm value cannot be matched back to the column (a 400 or an empty 200). */
const TYPED_COLUMN_BREAKDOWNS: ReadonlySet<string> = new Set(["release_id", "revenue_amount"]);

/** Why a schema-valid `compare` query is still refused, or `null`. Pure, so the API builder, the widget write
 *  guard and web code share it (a refined object cannot sit in the discriminated union). */
export function compareCombinationError(
  q: Pick<CompareQuery, "base" | "control" | "treatment">,
): string | null {
  if (q.base.breakdownProperty === undefined) {
    return "compare needs base.breakdownProperty: its values are the two arms.";
  }
  if (TYPED_COLUMN_BREAKDOWNS.has(q.base.breakdownProperty)) {
    return `compare cannot take "${q.base.breakdownProperty}" as its breakdown: it is not a text column, so its values cannot be matched as arms. Use a text field (a property such as platform, or experiment_variant:<key>).`;
  }
  if (q.control === q.treatment) return "control and treatment must be two different arms.";
  // Postgres rejects a NUL in a text parameter (22021): a 500 for the window statement, so refuse it here.
  if (q.control.includes("\u0000") || q.treatment.includes("\u0000")) {
    return "control and treatment cannot contain a NUL character.";
  }
  if (q.base.kind !== "numeric_property") return null;
  const degenerate = numericPropertyCombinationError(q.base);
  if (degenerate !== null) return degenerate;
  if (q.base.unit !== "subject") {
    return 'compare takes a numeric_property base with unit "subject" (an interval needs one value per member).';
  }
  if (q.base.stat !== "sum" && q.base.stat !== "avg") {
    return "compare takes a numeric_property base with stat sum or avg; a percentile has no interval.";
  }
  return null;
}

// ── Result ─────────────────────────────────────────────────────────────

/** `"experiment"` only for the two designed arms of an `experiment_variant:<key>` breakdown (randomized);
 *  every other difference is `"observational"` and lists why in `confounds`. */
export type CompareMethod = "experiment" | "observational";

/** Why an observational difference is not an experiment readout. Closed set; facts, not causes. */
export type CompareConfound =
  /** The breakdown is a property, not `experiment_variant:<key>`. */
  | "not_randomized"
  /** An arm is not a designed variant of the experiment. */
  | "arm_not_designed_variant"
  /** `control` is not the experiment's designed control. */
  | "control_not_designed_control"
  /** Assigned subjects per variant disagree with the designed weights (sample-ratio mismatch). */
  | "srm_mismatch"
  /** The sample-ratio check did not run (statement timeout, nobody assigned, or no usable designed weights). */
  | "srm_unverified"
  /** Per-member statistics only see members with rows, so the sample is selected after assignment (only the conversion rate uses every assigned member). */
  | "post_assignment_selection";

/** What each arm's `value` is. */
export type CompareStatistic =
  /** `timeseries` count: events per member with at least one event. */
  | "per_member_count"
  /** `timeseries` count_distinct subject: share of assigned members who converted within the window (experiment; the denominator is
   *  the members assigned by the window END, not window-bounded, while successes are window-bound; both arms use the same
   *  definition, so the arm comparison is ITT-valid) or the distinct count (observational). */
  | "conversion_rate"
  /** `timeseries` count_distinct of another field: the distinct count. */
  | "distinct_count"
  /** `numeric_property`: mean over members of each member's sum (sum and avg alike). */
  | "per_member_mean"
  /** `ratio`: numerator per denominator member. */
  | "per_member_ratio";

/** Typed reason a window has no interval. `needed` is the floor that was missed, when there is one. */
export type CompareRefusalReason =
  /** Fewer than 30 members in an arm (Welch). `needed: 30`. */
  | "min_n"
  /** Fewer than 5 successes or 5 failures in an arm (two-proportion). `needed: 5`. */
  | "min_successes"
  /** Every member in both arms has the same value. */
  | "zero_variance"
  /** The assigned members per variant contradict the designed weights. */
  | "srm_mismatch"
  /** Observational distinct-member count: there is no assigned denominator to make a rate of. */
  | "no_denominator"
  /** `count_distinct` of a field other than the member: a distinct count has no per-member sample. */
  | "no_interval_for_statistic"
  /** The window statement hit its time limit; `deltaSeries` is still returned. */
  | "statement_timeout";

export interface CompareRefusal {
  reason: CompareRefusalReason;
  needed?: number;
}

export interface CompareArm {
  /** The arm's breakdown value. */
  label: string;
  /** Members in this arm over the WHOLE window (recounted, never a sum of buckets); for a conversion rate on a designed pair it is the members assigned by the window end; `null` when the window statement did not finish. */
  n: number | null;
  /** The `statistic` over the window; `null` when the arm has no members. */
  value: number | null;
}

export interface CompareDeltaPoint {
  bucketIso: string;
  /** `YYYY-MM-DDTHH:mm:ss` local label in `displayTimezone`. */
  bucketLocal?: string;
  /** treatment minus control of the base kind's value in that bucket; `null` when either arm has no value there (a gap, never 0).
   *  A point difference, no interval. 🔴 For a count / sum / presence base that bucket value is NOT the window headline's unit:
   *  the headline is a per-member statistic over the whole window (see `CompareStatistic`), so the two do not add up or compare. */
  delta: number | null;
}

export interface CompareWindow {
  fromIso: string;
  toIso: string;
  completeThroughIso: string;
  completeDays: number;
  /** The sampling unit: members (`COALESCE(user_id, anonymous_id)`; `user_id` for an experiment breakdown). */
  unit: "subject";
  /** `[control, treatment]`. */
  arms: CompareArm[];
  /** treatment minus control of the arms' `value`; `null` when either arm has none. */
  absoluteDifference: number | null;
  /** `absoluteDifference` over the control's value; `null` when that is 0 or missing. */
  relativeDifference: number | null;
  /** Interval for `absoluteDifference` at `confidence`; `null` whenever `refusal` is set. */
  ci: [number, number] | null;
  confidence: number;
  pValue: number | null;
  test: "welch_t" | "two_proportion_z" | null;
  /** The interval excludes zero on the side of the difference. `null` without an interval. */
  significant: boolean | null;
  refusal: CompareRefusal | null;
  /** Smallest difference this many members could detect at 80% power; `null` when not computable. */
  detectableAt: { absolute: number; relative: number } | null;
  /** Sample-ratio check over the experiment's assigned members per variant; absent outside an experiment breakdown and whenever it could not run (`srm_unverified`). */
  srm?: { chiSquare: number; pValue: number; mismatch: boolean };
}

export interface CompareResult extends ExperimentVariantDiagnostics {
  kind: "compare";
  /** The base query's kind. */
  base: "timeseries" | "numeric_property" | "ratio";
  statistic: CompareStatistic;
  control: string;
  treatment: string;
  method: CompareMethod;
  /** Present, and non-empty, only for `observational`. */
  confounds?: CompareConfound[];
  /** Active members per pseudo-label an experiment breakdown excludes (`(unassigned)`, `(ambiguous)`, `(override)`); `{}` otherwise. */
  excludedLabels: Record<string, number>;
  /** Per-bucket difference at `interval`; follows the base query's own window and partial-bucket rules. */
  deltaSeries: CompareDeltaPoint[];
  interval: QueryInterval;
  displayTimezone?: string;
  dataCoverageFromIso?: string;
  /** Rows of the arms with neither `user_id` nor `anonymous_id`: no member owns them. */
  subjectlessEventCount?: number;
  window: CompareWindow;
}
