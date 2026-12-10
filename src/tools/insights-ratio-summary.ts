/**
 * One-paragraph reading of a `ratio` insights result for `insights_query` (`dashboards.ts`).
 * Result shape: `vendor/insights-query.ts` `RatioResult`; semantics: `packages/shared/src/insights/query-results-ratio.ts`.
 *
 * 🔴 Facts only. It never prints a sum or average of `value` across buckets (per-bucket rates are not summable) nor a
 * window-wide denominator (distinct subjects do not add across buckets), and a null `value` is shown as null, never 0.
 */

import type { RatioResult } from "../vendor/index.js";
import { wrapUntrusted } from "../lib/untrust.js";
import {
  coverageSentence,
  experimentVariantSentence,
  localLabel,
  partialSentence,
} from "./insights-numeric-summary.js";

type Point = RatioResult["series"][number]["points"][number];

/** No bucket holds a numerator or a denominator event; the reader must be told where it looked. */
export function isEmptyRatioResult(d: RatioResult): boolean {
  return d.series.every((s) => s.points.every((p) => p.numerator === 0 && p.denominator === 0));
}

/**
 * Lead for an all-zero result. States the scanned-row counts as facts; the generic "another
 * environment" hint is kept only when nothing was scanned at all (no subjectless, no unreadable value).
 */
export function ratioEmptyLead(d: RatioResult, where: string): string {
  const subjectless = d.subjectlessEventCount ?? 0;
  const nonNumeric = d.nonNumericValueCount ?? 0;
  if (subjectless === 0 && nonNumeric === 0) {
    return `0 events in ${where}. If you expected data, it may be in another environment: \`environment_list\` shows them.`;
  }
  return (
    `No numerator or denominator events were counted in ${where}.` +
    (subjectless > 0
      ? ` ${subjectless} scanned event${subjectless === 1 ? " had" : "s had"} neither user_id nor anonymous_id and ${subjectless === 1 ? "is" : "are"} in no numerator or denominator.`
      : "") +
    (nonNumeric > 0
      ? ` ${nonNumeric} numerator event${nonNumeric === 1 ? " had" : "s had"} a stored value that was not a readable number.`
      : "")
  );
}

const num = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) ? n : 0);

const fmt = (p: Point) =>
  `numerator=${num(p.numerator)} denominator=${num(p.denominator)} value=${typeof p.value === "number" && Number.isFinite(p.value) ? p.value : null}`;

const HOUR_MS = 3_600_000;
/** Lower bound of a bucket's length per grain. Day and week use their DST-short length so a complete
 *  bucket is never called truncated; a window end less than an hour off alignment can go unflagged. */
const MIN_BUCKET_MS: Record<string, number> = {
  minute: 60_000,
  hour: HOUR_MS,
  day: 23 * HOUR_MS,
  week: 167 * HOUR_MS,
};

type Kind = "complete" | "partial" | "truncated" | "head";

/**
 * Classify a bucket from the server's own window facts.
 * - partial: `incompleteFromIso` is set and the bucket starts at or after it (every grain).
 * - partial, day/week grain only: it starts at or after `completeThroughIso` (a DAY-level fact, so it
 *   says nothing about hours or minutes).
 * - `total`: the one bucket is partial when the window ends mid-period (earlier of the two cutoffs < toIso).
 * - head: the bucket starts before `fromIso`, so the window start cuts it short (e.g. `last: "1h"` at hour grain).
 * - truncated: not partial, but the window end cuts it short (`toIso` is not bucket-aligned).
 */
function classify(d: RatioResult, p: Point): Kind {
  // Invariant: `incompleteFromIso` is never earlier than `fromIso` (`resolveCalendarWindow` takes
  // `max(now's bucket, from)` or `from` itself), so a bucket cannot be both `head` and `partial` by it.
  const inc = d.incompleteFromIso;
  const through = d.completeThroughIso;
  if (d.interval === "total") {
    const cuts = [inc, through !== undefined && through < d.toIso ? through : undefined].filter(
      (x): x is string => x !== undefined,
    );
    return cuts.some((c) => c < d.toIso) ? "partial" : "complete";
  }
  if (Date.parse(p.bucketIso) < Date.parse(d.fromIso)) return "head";
  if (inc !== undefined && p.bucketIso >= inc) return "partial";
  const dayLevel = d.interval === "day" || d.interval === "week";
  if (dayLevel && through !== undefined && through < d.toIso && p.bucketIso >= through) {
    return "partial";
  }
  const min = MIN_BUCKET_MS[d.interval];
  if (min !== undefined && Date.parse(d.toIso) - Date.parse(p.bucketIso) < min) return "truncated";
  return "complete";
}

export function summarizeRatioResult(d: RatioResult): string {
  const shown = d.series.slice(0, 3);
  const lines = shown.map((s) => {
    const kinds = s.points.map((p) => [p, classify(d, p)] as const);
    const complete = kinds.filter(([, k]) => k === "complete").map(([p]) => p);
    const partial = kinds.filter(([, k]) => k === "partial").map(([p]) => p);
    const truncated = kinds.filter(([, k]) => k === "truncated").map(([p]) => p);
    const head = kinds.filter(([, k]) => k === "head").map(([p]) => p);
    const nulls = complete.filter((p) => p.value === null).length;
    const last = [...complete].reverse().find((p) => p.value !== null);
    const numeratorTotal = complete.reduce((sum, p) => sum + num(p.numerator), 0);
    const latest = last
      ? `, latest non-null complete bucket ${localLabel(last.bucketLocal ?? last.bucketIso, d)}${fmt(last)}`
      : numeratorTotal > 0
        ? `, no complete bucket has a denominator, so no rate; its numerator events have no denominator`
        : ", no non-null complete bucket";
    const inProgress = partial.at(-1);
    return (
      `${wrapUntrusted(s.name)}: ${complete.length} complete bucket${complete.length === 1 ? "" : "s"}, ${nulls} with value null` +
      latest +
      `, numerator total over complete buckets=${numeratorTotal}` +
      (inProgress
        ? `; ${partial.length} in-progress bucket${partial.length === 1 ? "" : "s"} excluded from the above, latest ${localLabel(inProgress.bucketLocal ?? inProgress.bucketIso, d)}${fmt(inProgress)}`
        : "") +
      (head.length > 0
        ? `; first bucket truncated by the window start (not a full period), excluded from the above: ${localLabel(head[0]!.bucketLocal ?? head[0]!.bucketIso, d)}${fmt(head[0]!)}`
        : "") +
      (truncated.length > 0
        ? `; final bucket truncated by the window end (not a full period), excluded from the above: ${localLabel(truncated.at(-1)!.bucketLocal ?? truncated.at(-1)!.bucketIso, d)}${fmt(truncated.at(-1)!)}`
        : "")
    );
  });
  const diagnostics = [
    d.nonNumericValueCount !== undefined && `nonNumericValueCount=${d.nonNumericValueCount}`,
    d.subjectlessEventCount !== undefined && `subjectlessEventCount=${d.subjectlessEventCount}`,
    d.multiSeriesSubjectCount !== undefined &&
      `multiSeriesSubjectCount=${d.multiSeriesSubjectCount}`,
    `denominatorlessNumerator=${d.denominatorlessNumerator}`,
  ].filter((x): x is string => typeof x === "string");
  return (
    `ratio: ${d.series.length} series (interval=${d.interval}, ${d.fromIso} → ${d.toIso}). ` +
    `value is per bucket (null = denominator 0, so no rate; not a zero rate); no window-wide rate or denominator is printed because denominators (distinct subjects) do not add across buckets.` +
    (lines.length > 0
      ? ` ${d.series.length > shown.length ? `First ${shown.length} of ${d.series.length} series (server order): ` : ""}${lines.join("; ")}.`
      : "") +
    partialSentence(d) +
    coverageSentence(d) +
    experimentVariantSentence(d) +
    ` Diagnostics: ${diagnostics.join(", ")}.`
  );
}

/** One sentence for the widget tools' descriptions: they do not accept this kind. */
export const RATIO_NOT_A_WIDGET =
  "ratio queries are not a widget kind in this MCP; use insights_query.";

/** `insights_query` description section for the `ratio` kind. */
export const RATIO_QUERY_HELP =
  "**ratio** — numerator events per DISTINCT SUBJECT of the denominator events, per time bucket.\n" +
  "  `{ kind: 'ratio', numerator: {event, value, filters?}, denominator: {event?, filters?}, interval, range, filters?, breakdownProperty?, breakdownLimit?, completeDaysOnly?, completePeriodsOnly? }`\n" +
  "  There is no top-level `event`. `numerator.value` is `{kind:'event_count'}` or `{kind:'property', field}` (sum of a numeric property); `denominator.event` absent = any event. " +
  "A `breakdownProperty` of `timestamp` is refused (400). " +
  "Each point carries `numerator` (summable across buckets), `denominator` (distinct subjects; NOT summable) and `value` (`null` when the denominator is 0, never 0). " +
  "With `breakdownLimit`, series rank by scanned event volume (rows scanned in the series, both sides), not by the metric, and the tail is one `(other)` series whose denominator is re-counted over the merged tail (a subject under two tail values counts once). " +
  "With `interval: 'total'` the API ends the window at the last complete local day when it holds one (as `numeric_property`). The first and last buckets can be truncated by the window and are reported as such. " +
  "A subject with numerator events only is in the numerator but not the denominator, and counts as a subject only through the denominator events. " +
  "`breakdownProperty: 'experiment_variant:<experimentKey>'` labels each `user_id` with the variant in its stored assignment record (see `sheepit_help { topic: \"insights\" }`). " +
  "Never sum or average `value` across buckets. The result carries `denominatorlessNumerator` and, when present, `nonNumericValueCount`, `subjectlessEventCount`, `multiSeriesSubjectCount`. " +
  "Needs an API that knows this kind: an older API answers 400 for `ratio`.\n\n";
