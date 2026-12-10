/** Vendored result shapes per query kind and the `InsightsQueryResult` union. Mirrors `packages/shared/src/insights/query-results*.ts`; aggregator: `insights-query.ts`. */
import type { QueryInterval } from "./insights-query-base.js";
import type { NumericPropertyStat } from "./insights-query-kinds.js";
import type { CompareResult } from "./insights-query-compare.js";

// ── Query result shape ─────────────────────────────────────────────────

/**
 * Timeseries result: one or more named series, each a list of
 * `{bucketIso, value}` points. The server fills missing buckets with 0
 * so the renderer can plot a continuous line without gap detection.
 */
export interface TimeseriesPoint {
  bucketIso: string;
  /** `YYYY-MM-DDTHH:mm:ss` — the bucket's LOCAL label in `displayTimezone`,
   *  no offset. Optional so older cached/replayed responses still parse. */
  bucketLocal?: string;
  value: number;
}

export interface TimeseriesSeries {
  name: string;
  points: TimeseriesPoint[];
}

/** Mirrors shared `ExperimentVariantDiagnostics`: facts an `experiment_variant:<key>` breakdown adds to a result. */
export interface ExperimentVariantDiagnostics {
  assignedSubjectCount?: number;
  assignmentCoverage?: 0;
  preAssignmentEventCount?: number;
  staleAssignmentSetCount?: number;
}

export interface TimeseriesResult extends ExperimentVariantDiagnostics {
  kind: "timeseries";
  series: TimeseriesSeries[];
  /** Echoed for the renderer so it can label axes correctly. */
  interval: QueryInterval;
  /** Resolved absolute time bounds. */
  fromIso: string;
  toIso: string;
  /**
   * Count of rows that matched every OTHER filter/scope but were excluded
   * because a stored `app_version`/`os_version`/`sdk_version` (or JSON
   * `...version` path) value used in an ordered (`gt`/`gte`/`lt`/`lte`)
   * filter was not a comparable version (malformed/prerelease/SHA — never
   * NULL, which is absence, not malformation). Present ONLY when the query
   * carries at least one such ordered version filter; omitted otherwise —
   * do not read `undefined` as zero.
   */
  excludedInvalidVersionCount?: number;
  /**
   * Set ONLY when the query had ≥1 ordered version filter AND the
   * companion `excludedInvalidVersionCount` query itself failed — that
   * count is a DIAGNOSTIC, so its failure never fails the main `series`
   * result. `"timeout"` = the count statement hit its own budget;
   * `"error"` = any other failure. Mirrors
   * `packages/shared/src/insights/query-results.ts`'s `TimeseriesResult` — keep
   * both in sync (see the vendor README).
   */
  excludedInvalidVersionCountStatus?: "timeout" | "error";
  /**
   * The earliest instant THIS CALLER can be answered for: the later of the
   * storage retention horizon, the project's `created_at`, and the caller's
   * plan-retention cutoff (first instant of local day `today − N` in
   * `displayTimezone`). `series` is gap-filled, so a bucket before the storage
   * / creation floor returns 0 and is indistinguishable from a genuinely-idle
   * one — a window starting before it is TRUNCATED, not empty; a request
   * starting before the PLAN floor is refused 400 with
   * `details.reason: "range_beyond_retention"`. Do not average or compare
   * across it without accounting for that. Absent = unknown coverage, never
   * "fully covered".
   *
   * 🔴 It is an OPTIMISTIC floor derived from the retention CONFIG,
   * `projects.created_at` and the plan — NOT from the partitions that actually
   * exist. Treat it as "nothing before this can be queried", never as "data
   * exists from here".
   */
  dataCoverageFromIso?: string;
  /** Validated IANA zone every bucket in `series` resolved against. */
  displayTimezone?: string;
  /**
   * Exclusive end of the COMPLETE local days inside `[fromIso, toIso)` — the
   * start of the local day containing "now", clamped into the window.
   *
   * 🔴 Every mean, total and comparison is taken over
   * `[fromIso, completeThroughIso)`. A partial day never enters one (founder
   * decision, 2026-09-23): yesterday is the latest DAU until today finishes.
   * Points at or after this instant are "today so far" — a separate labelled
   * figure, never folded into the headline.
   */
  completeThroughIso?: string;
  /** Count of complete local days in `[fromIso, completeThroughIso)`. `0` for
   *  a sub-day or wholly-in-progress window. */
  completeDays?: number;
  /**
   * First bucket (this query's grain, in `displayTimezone`) still IN PROGRESS
   * at query time. Absent when every bucket is complete. Points at or after
   * it are provisional, not finished.
   */
  incompleteFromIso?: string;
  /**
   * The comparison window: the same number of LOCAL CALENDAR days immediately
   * before `fromIso`, resolved server-side in the project timezone.
   *
   * 🔴 Both absent means NO honest comparison exists — a window made only of
   * an in-progress day has nothing complete to compare against. Suppress the
   * delta; never invent a window client-side.
   */
  previousFromIso?: string;
  previousToIso?: string;
}

// ── Funnel result ──────────────────────────────────────────────────────

export interface FunnelStep {
  event: string;
  count: number;
  percentage: number;
  dropOff: number | null;
}

export interface FunnelResult {
  kind: "funnel";
  steps: FunnelStep[];
  overallConversion: number;
  conversionWindow: string;
  fromIso: string;
  toIso: string;
}

// ── Retention result ───────────────────────────────────────────────────

export interface RetentionCohort {
  period: string;
  size: number;
  retention: (number | null)[];
}

export interface RetentionResult {
  kind: "retention";
  interval: "day" | "week";
  cohorts: RetentionCohort[];
  fromIso: string;
  toIso: string;
}

// ── Numeric-property result ────────────────────────────────────────────

/** `value` is `null` (never 0) for a bucket with nothing to take the statistic
 *  over. `n` = events (`unit: "event"`) or members (`unit: "subject"`) behind it;
 *  `0` exactly when `value` is `null`. Mirrors shared `NumericPropertyPoint`. */
export interface NumericPropertyPoint {
  bucketIso: string;
  bucketLocal?: string;
  value: number | null;
  n: number;
}

export interface NumericPropertySeries {
  name: string;
  points: NumericPropertyPoint[];
}

export interface NumericPropertyResult extends ExperimentVariantDiagnostics {
  kind: "numeric_property";
  series: NumericPropertySeries[];
  interval: QueryInterval;
  stat: NumericPropertyStat;
  unit: "event" | "subject";
  fromIso: string;
  toIso: string;
  /** Events that HAD a stored value at `value.field` that is not a readable
   *  number; left out of every statistic. Absent for `event_count`; present with
   *  `0` otherwise — absence is not zero. */
  nonNumericValueCount?: number;
  /** `unit: "subject"` only: matching events with a readable value but neither `user_id`
   *  nor `anonymous_id`; left out of every statistic. Mirrors shared. */
  subjectlessEventCount?: number;
  /** `unit: "subject"` with a `breakdownProperty` only: members that contribute under more than one
   *  series in the window. Present with `0` when none do; absent otherwise. Mirrors shared. */
  multiSeriesSubjectCount?: number;
  displayTimezone?: string;
  dataCoverageFromIso?: string;
  completeThroughIso?: string;
  completeDays?: number;
  incompleteFromIso?: string;
  previousFromIso?: string;
  previousToIso?: string;
}

// ── Ratio result ───────────────────────────────────────────────────────

/** `numerator` is summable across buckets; `denominator` (distinct subjects) is NOT.
 *  `value` is `null` (never 0) when `denominator` is 0. Mirrors shared `RatioPoint`. */
export interface RatioPoint {
  bucketIso: string;
  bucketLocal?: string;
  numerator: number;
  denominator: number;
  value: number | null;
}

export interface RatioSeries {
  name: string;
  points: RatioPoint[];
}

export interface RatioResult extends ExperimentVariantDiagnostics {
  kind: "ratio";
  series: RatioSeries[];
  interval: QueryInterval;
  fromIso: string;
  toIso: string;
  /** Numerator events with a stored value that is not a readable number; excluded.
   *  Absent for `event_count`. */
  nonNumericValueCount?: number;
  /** Every scanned row, on either side, with neither `user_id` nor `anonymous_id`:
   *  no subject owns it, so it is in no numerator and no denominator. Always present. */
  subjectlessEventCount?: number;
  /** With a `breakdownProperty` only: subjects present under more than one series. */
  multiSeriesSubjectCount?: number;
  /** Numerator total in buckets/series whose denominator is 0, and ONLY those. `0` when none.
   *  The numerator is NOT intersected with the denominator's subjects: a numerator event by a
   *  subject absent from a NON-zero denominator still counts in `value`, and is not reported here. */
  denominatorlessNumerator: number;
  displayTimezone?: string;
  dataCoverageFromIso?: string;
  completeThroughIso?: string;
  completeDays?: number;
  incompleteFromIso?: string;
  previousFromIso?: string;
  previousToIso?: string;
}

export type InsightsQueryResult =
  | TimeseriesResult
  | NumericPropertyResult
  | RatioResult
  | CompareResult
  | FunnelResult
  | RetentionResult;
