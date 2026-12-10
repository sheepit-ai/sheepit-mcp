/**
 * One-line reading of a `numeric_property` insights result for `insights_query`
 * (`dashboards.ts`). Result shape: `vendor/insights-query.ts` `NumericPropertyResult`.
 *
 * 🔴 It never adds or averages `value` across buckets: a mean of means or a percentile of
 * percentiles is not the window's statistic, and an empty bucket is `null`, not 0.
 */

import type {
  ExperimentVariantDiagnostics,
  InsightsQuery,
  NumericPropertyResult,
} from "../vendor/index.js";
import { wrapUntrusted } from "../lib/untrust.js";

type NumericQuery = Extract<InsightsQuery, { kind: "numeric_property" }>;

/** Every bucket empty: the reader must be told where it looked. */
export function isEmptyNumericResult(d: NumericPropertyResult): boolean {
  return d.series.every((s) => s.points.every((p) => p.value === null));
}

/** Stated once per output: by the lead when the result is empty, otherwise by the summary. */
function nonNumericSentence(d: NumericPropertyResult): string {
  const n = d.nonNumericValueCount ?? 0;
  return n > 0
    ? ` ${n} matching event${n === 1 ? "" : "s"} had a stored value that was not a readable number.`
    : "";
}

/** `unit: "subject"` only; stated by the summary (always printed), never when 0 or absent. */
function subjectlessSentence(d: NumericPropertyResult, unit: "event" | "subject"): string {
  const n = d.subjectlessEventCount ?? 0;
  return unit === "subject" && n > 0
    ? ` ${n} matching event${n === 1 ? " carried" : "s carried"} neither user_id nor anonymous_id and ${n === 1 ? "is" : "are"} not in any member's statistic.`
    : "";
}

/** `unit: "subject"` only, and only when > 0 (query-results.ts: such a member sits in each series, so they are not disjoint). */
function multiSeriesSentence(d: NumericPropertyResult, unit: "event" | "subject"): string {
  const n = d.multiSeriesSubjectCount ?? 0;
  return unit === "subject" && n > 0
    ? ` ${n} member${n === 1 ? "" : "s"} contributed under more than one series, so the series are not disjoint member sets.`
    : "";
}

/**
 * Lead for a result with no value in any bucket. States only what the response contains, plus one
 * generic "check" hint; it names no cause.
 */
export function numericEmptyLead(
  d: NumericPropertyResult,
  query: InsightsQuery,
  where: string,
): string {
  const q = query.kind === "numeric_property" ? query : undefined;
  const what = q ? describeValue(q.value) : "the numeric property";
  const head =
    d.series.length === 0
      ? `No series returned for ${what} in ${where}.`
      : `Every bucket in ${d.series.length === 1 ? "the 1 series" : `all ${d.series.length} series`} is null (no statistic) in ${where}.`;
  const check = ["the event name"];
  if ((q?.filters?.length ?? 0) > 0) check.push("filters");
  if (q?.value.kind === "property") check.push("the field path");
  return (
    head +
    nonNumericSentence(d) +
    ` Check ${check.join(", ")}.` +
    " If you expected data, it may be in another environment: `environment_list` shows them."
  );
}

export function summarizeNumericResult(d: NumericPropertyResult, query: InsightsQuery): string {
  const stat = query.kind === "numeric_property" ? query.stat : d.stat;
  const unit = query.kind === "numeric_property" ? query.unit : d.unit;
  const measured =
    query.kind === "numeric_property" ? describeValue(query.value) : "the numeric property";
  const across =
    unit === "subject" ? "members (each reduced to a per-member total first)" : "events";
  const shown = d.series.slice(0, 3);
  const lines = shown.map((s) => {
    const filled = s.points.filter((p) => p.value !== null);
    const last = filled[filled.length - 1];
    return (
      `${wrapUntrusted(s.name)}: ${filled.length}/${s.points.length} buckets with data` +
      (last ? `, latest ${localLabel(last.bucketLocal, d)}= ${last.value} over n=${last.n}` : "")
    );
  });
  const isPercentile = stat.startsWith("p");
  let minN: number | undefined;
  if (isPercentile) {
    for (const s of d.series)
      for (const p of s.points)
        if (p.value !== null && (minN === undefined || p.n < minN)) minN = p.n;
  }
  const descriptive = isPercentile
    ? ` ${stat} is a continuous (interpolated) percentile, descriptive only: no interval, no significance.` +
      (minN !== undefined ? ` Smallest sample behind any bucket: n=${minN}.` : "")
    : "";
  const partial = partialSentence(d);
  const coverage = coverageSentence(d);
  return (
    `numeric_property: ${stat} of ${measured} across ${across}, ${d.series.length} series ` +
    `(interval=${d.interval}, ${d.fromIso} → ${d.toIso}). ` +
    `An empty bucket is null (no statistic), never 0; values are per bucket and must not be summed or averaged across buckets.` +
    (lines.length > 0
      ? ` ${d.series.length > shown.length ? `First ${shown.length} of ${d.series.length} series (server order): ` : ""}${lines.join("; ")}.`
      : "") +
    descriptive +
    partial +
    coverage +
    subjectlessSentence(d, unit) +
    multiSeriesSentence(d, unit) +
    experimentVariantSentence(d) +
    (isEmptyNumericResult(d) ? "" : nonNumericSentence(d))
  );
}

/**
 * What an `experiment_variant:<key>` breakdown reports, as facts only (no reading of any arm); "" for any other
 * result. `assignmentCoverage: 0` means the table exists but no stored assignment record matched, so every subject
 * is `(unassigned)`; `staleAssignmentSetCount` counts records for a variant the experiment no longer has.
 */
export function experimentVariantSentence(d: ExperimentVariantDiagnostics): string {
  const parts = [
    d.assignmentCoverage !== undefined &&
      `assignmentCoverage=${d.assignmentCoverage} (no stored assignment record matched this experiment here, so every subject is labelled (unassigned))`,
    d.assignedSubjectCount !== undefined &&
      `assignedSubjectCount=${d.assignedSubjectCount} (subjects with a stored assignment record for this experiment)`,
    d.preAssignmentEventCount !== undefined &&
      `preAssignmentEventCount=${d.preAssignmentEventCount} (events before a subject's first assignment record, left out of every series)`,
    d.staleAssignmentSetCount !== undefined &&
      `staleAssignmentSetCount=${d.staleAssignmentSetCount} (stored assignment records for a variant this experiment no longer has; they label nobody)`,
  ].filter((x): x is string => typeof x === "string");
  return parts.length === 0
    ? ""
    : ` Experiment variant: ${parts.join("; ")}. Labels: a variant key, (unassigned) = no matching record (anonymous events included), (ambiguous) = non-override records disagree on the variant, (override) = an admin override record (wins over ambiguity), (other) = the breakdownLimit tail.`;
}

/** Window facts shared by the numeric and ratio summaries. */
export type WindowFacts = Pick<
  NumericPropertyResult,
  "interval" | "fromIso" | "toIso" | "displayTimezone" | "incompleteFromIso" | "dataCoverageFromIso"
>;

/** "Data from X onward is in progress" (and, for one `total` bucket, that it includes that period); "" when absent. */
export function partialSentence(d: WindowFacts): string {
  const inc = d.incompleteFromIso;
  return inc === undefined
    ? ""
    : ` Data from ${inc} onward is in progress (not final).` +
        (d.interval === "total" && inc >= d.fromIso && inc < d.toIso
          ? " This single bucket includes an in-progress period."
          : "");
}

/** "Window is TRUNCATED" when the caller cannot be answered for the window's start; "" otherwise. */
export function coverageSentence(d: WindowFacts): string {
  return d.dataCoverageFromIso !== undefined && d.dataCoverageFromIso > d.fromIso
    ? ` Window is TRUNCATED: nothing before ${d.dataCoverageFromIso} can be queried.`
    : "";
}

/** The bucket's LOCAL label plus the zone; "" when the server sent no `bucketLocal` (never the UTC instant). */
export function localLabel(bucketLocal: string | undefined, d: WindowFacts): string {
  if (!bucketLocal) return "";
  const sub = d.interval === "hour" || d.interval === "minute";
  const label = sub ? bucketLocal.slice(0, 16).replace("T", " ") : bucketLocal.slice(0, 10);
  return `${label}${d.displayTimezone ? ` (${d.displayTimezone})` : ""} `;
}

function describeValue(v: NumericQuery["value"]): string {
  return v.kind === "event_count" ? "event count" : wrapUntrusted(v.field);
}

/** One sentence for the widget tools' descriptions: they do not accept this kind. */
export const NUMERIC_NOT_A_WIDGET =
  "numeric_property queries are not a widget kind in this MCP; use insights_query.";

/** `insights_query` description section for the `numeric_property` kind. */
export const NUMERIC_PROPERTY_QUERY_HELP =
  "**numeric_property** — sum / mean / percentile of a NUMERIC event property per time bucket (order value, latency, items per cart).\n" +
  "  `{ kind: 'numeric_property', event, value, stat, unit, interval, range, filters?, breakdownProperty?, breakdownLimit?, completeDaysOnly?, completePeriodsOnly? }`\n" +
  "  `value` is `{kind:'property', field:'event_properties.<key>'|'event_context.<path>'}` (the number stored on each event) or " +
  "`{kind:'event_count'}` (1 per event; only meaningful with `unit:'subject'`). `field` and `breakdownProperty` are at most 200 characters. A `breakdownProperty` of `timestamp` is refused (400); `'experiment_variant:<experimentKey>'` splits by each user's assigned variant (`sheepit_help { topic: \"insights\" }`). " +
  "`stat` is 'sum'|'avg'|'p50'|'p75'|'p90'|'p95'|'p99'; percentiles are continuous (interpolated) and DESCRIPTIVE only: there is no interval and no significance, so never call a difference between two percentiles significant. " +
  "`unit` is what the statistic is taken ACROSS: `'event'` takes it over the raw event values (p95 of order values); `'subject'` first reduces every member in a bucket to the SUM of the field " +
  "(or to its number of events for `event_count`) and then takes the statistic across members, so it is a per-member figure (spend per member, events per member) and a member with 50 events no longer outweighs 50 members with one. " +
  "`{value: event_count, unit: 'event'}` is refused locally for every stat (each event counts 1); use `unit:'subject'` for events per member. Events with neither `user_id` nor `anonymous_id` drop out of `unit:'subject'`. " +
  "An empty bucket is `value: null`, never 0, and each point carries `n` (events or members behind it; read it before trusting a percentile: p99 of 12 values is nearly their maximum). " +
  "`n` is per bucket and per series: a member can count in several buckets and in several series, so `n` is not summed across them. " +
  "For any stat with interval 'total', the API ends the window at the last complete local day when the window holds one, even without `completeDaysOnly`. " +
  "Never sum or average `value` across buckets (a mean of means or a percentile of percentiles is not the window's figure). " +
  "A stored value that is not a readable number is left out and counted in `nonNumericValueCount` (an absent property and a stored JSON null are no value and are not counted). " +
  "With `breakdownLimit`, values rank by their number of contributing events and the tail is one `(other)` series whose statistic is recomputed over the merged tail (a real breakdown value literally named `(other)` is merged into that tail by the server). " +
  "Needs an API that knows this kind: an older API answers 400 for `numeric_property`.\n\n";
