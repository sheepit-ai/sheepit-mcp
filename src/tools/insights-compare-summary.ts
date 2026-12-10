/**
 * One-paragraph reading of a `compare` insights result for `insights_query` (`dashboards.ts`).
 * Result shape: `vendor/insights-query-compare.ts` `CompareResult`; semantics:
 * `packages/shared/src/insights/query-results-compare.ts`.
 *
 * 🔴 Facts only. It names the method on every number, never calls an observational difference a "lift" (that word
 * is for `method: "experiment"` only, and even there it is the caller's, not this text's), never prints a cause,
 * and never sums or averages a per-bucket value. A withheld interval is stated with the floor that was missed,
 * and no difference is printed beside it: a refusal replaces the number.
 */

import type { CompareResult } from "../vendor/index.js";
import { wrapUntrusted } from "../lib/untrust.js";
import { experimentVariantSentence } from "./insights-numeric-summary.js";

type Confound = NonNullable<CompareResult["confounds"]>[number];

const CONFOUND_FACT: Record<Confound, string> = {
  not_randomized: "the arms are values of a property, not an experiment assignment",
  arm_not_designed_variant: "an arm is not a variant of the experiment",
  control_not_designed_control: "control is not the experiment's designed control",
  srm_mismatch: "the assigned members per variant differ from the designed weights",
  srm_unverified: "the balance of assigned members per variant was not checked",
  post_assignment_selection:
    "only members with matching events are in each arm, so who is counted can depend on the variant",
};

const REFUSAL_FACT: Record<NonNullable<CompareResult["window"]["refusal"]>["reason"], string> = {
  min_n: "fewer than 30 members in an arm",
  min_successes: "fewer than 5 successes or 5 failures in an arm",
  zero_variance: "every member in both arms has the same value",
  srm_mismatch: "the assigned members per variant differ from the designed weights",
  no_denominator:
    "an observational distinct-member count has no assigned denominator to make a rate of",
  no_interval_for_statistic:
    "a distinct count of a field other than the member has no per-member sample",
  statement_timeout:
    "the whole-window statement hit its time limit; the per-bucket series is still returned",
};

const METHOD_FACT: Record<CompareResult["method"], string> = {
  experiment:
    "the arms are two designed variants of an experiment_variant breakdown (randomized assignment)",
  observational: "observational",
};

const finite = (n: unknown): number | null =>
  typeof n === "number" && Number.isFinite(n) ? n : null;
const show = (n: unknown): string => String(finite(n));

/** No member in either arm and no per-bucket value: the reader must be told where it looked. */
export function isEmptyCompareResult(d: CompareResult): boolean {
  return (
    d.window.arms.every((a) => a.n === 0) && d.deltaSeries.every((p) => finite(p.delta) === null)
  );
}

/** Lead for an empty result; states what was (not) counted instead of hinting at a cause. */
export function compareEmptyLead(d: CompareResult, where: string): string {
  return (
    `No members in either arm (${wrapUntrusted(d.control)}, ${wrapUntrusted(d.treatment)}) over the complete days of ${where}.` +
    ` If you expected data, check the arm values against the breakdown's series in a ${d.base} insights_query and the environment (\`environment_list\`).`
  );
}

export function summarizeCompareResult(d: CompareResult): string {
  const w = d.window;
  const control = wrapUntrusted(d.control);
  const treatment = wrapUntrusted(d.treatment);
  const arms = w.arms
    .map(
      (a) =>
        `${wrapUntrusted(a.label)}: n=${a.n === null ? "unknown" : a.n}, value=${show(a.value)}`,
    )
    .join("; ");
  const head =
    `compare ${treatment} vs ${control} (base=${d.base}, statistic=${d.statistic}, method=${d.method}: ${METHOD_FACT[d.method] ?? d.method}` +
    (d.confounds !== undefined && d.confounds.length > 0
      ? `; confounds: ${d.confounds.map((c) => CONFOUND_FACT[c] ?? c).join(", ")}`
      : "") +
    `). Window ${w.fromIso} → ${w.toIso} (${w.completeDays} complete days; members counted once over the whole window, never summed over buckets; a conversion rate on a designed pair counts members assigned by the window end). ${arms}.`;

  const difference =
    w.absoluteDifference === null
      ? ""
      : ` Difference (treatment minus control) = ${show(w.absoluteDifference)}` +
        (w.relativeDifference === null ? "" : ` (${show(w.relativeDifference)} of control)`) +
        ".";
  const interval =
    w.ci !== null
      ? ` ${Math.round(w.confidence * 1000) / 10}% interval [${show(w.ci[0])}, ${show(w.ci[1])}], p=${show(w.pValue)}, test=${w.test}, ` +
        `${w.significant === true ? "the interval excludes zero" : "the interval includes zero"}.`
      : w.refusal !== null
        ? ` Interval withheld: ${REFUSAL_FACT[w.refusal.reason] ?? w.refusal.reason}${w.refusal.needed !== undefined ? ` (floor ${w.refusal.needed})` : ""}.`
        : "";
  const detectable =
    w.detectableAt === null
      ? ""
      : ` At these sizes the smallest difference detectable at 80% power is ${show(w.detectableAt.absolute)} (${show(w.detectableAt.relative)} of control).`;
  const srm =
    w.srm === undefined
      ? ""
      : ` Sample-ratio check: p=${show(w.srm.pValue)}, ${w.srm.mismatch ? "mismatch" : "no mismatch"}.`;

  const inProgress = d.deltaSeries.filter((p) => p.bucketIso >= w.completeThroughIso).length;
  const known = d.deltaSeries.filter((p) => finite(p.delta) !== null).length;
  const series =
    ` Per-bucket difference (interval=${d.interval}, treatment minus control, point values with no interval): ${known} of ${d.deltaSeries.length} buckets have a value` +
    (inProgress > 0
      ? `; ${inProgress} bucket${inProgress === 1 ? "" : "s"} start${inProgress === 1 ? "s" : ""} at or after ${w.completeThroughIso} and ${inProgress === 1 ? "is" : "are"} not in the window figures`
      : "") +
    ".";
  const excluded = Object.entries(d.excludedLabels);
  const excludedSentence =
    excluded.length === 0
      ? ""
      : ` Excluded from both arms (active members): ${excluded.map(([k, v]) => `${k}=${v}`).join(", ")}.`;
  const subjectless =
    d.subjectlessEventCount !== undefined && d.subjectlessEventCount > 0
      ? ` ${d.subjectlessEventCount} scanned event${d.subjectlessEventCount === 1 ? " has" : "s have"} neither user_id nor anonymous_id and ${d.subjectlessEventCount === 1 ? "is" : "are"} in no arm.`
      : "";
  return (
    head +
    difference +
    interval +
    detectable +
    srm +
    series +
    excludedSentence +
    subjectless +
    experimentVariantSentence(d)
  );
}

/** One sentence for the widget tools' descriptions: they do not accept this kind. */
export const COMPARE_NOT_A_WIDGET =
  "compare queries are not a widget kind in this MCP; use insights_query.";

/** `insights_query` description section for the `compare` kind. */
export const COMPARE_QUERY_HELP =
  "**compare** — the same metric in two arms of a breakdown: one difference over the complete local days of the range, with an interval, plus a per-bucket difference.\n" +
  "  `{ kind: 'compare', base, control, treatment, confidence? }` where `base` is a `timeseries`, `numeric_property` (sum or avg per member) or `ratio` query WITH a `breakdownProperty`, and `control` / `treatment` are two of that breakdown's values (a property such as `platform`, or variants of `experiment_variant:<key>`). " +
  "`window` carries each arm's `n` (members, counted once over the whole window) and `value`, the difference and its interval, `detectableAt`, and a typed `refusal` instead of an interval (under 30 members per arm, under 5 successes or failures, zero variance, a sample-ratio mismatch, a statement timeout). " +
  "`deltaSeries` is the per-bucket difference of the base kind's own bucket value (a different unit from the per-member `window` figure for count, sum and presence), with no interval. `method` is `experiment` only for two designed arms of an `experiment_variant` breakdown; otherwise `observational` and `confounds` says why. Report a difference, and use the word lift only for `experiment`. " +
  "A 400 means no breakdown (or one on release_id, revenue_amount or timestamp), equal arms, a percentile or per-event numeric base, or a window with no complete local day. Needs an API that knows this kind: an older API answers 400 for `compare`.\n\n";
