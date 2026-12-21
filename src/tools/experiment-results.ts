/**
 * `experiment_results` — read-only wrapper over `GET /v1/experiments/:id/results` (secret key + viewer
 * role; the one query param is `segment_by`, one enrolment-attribute key). Response shape: `ExperimentResultsResponse` in
 * `packages/shared/src/types/api-contracts.ts`; the engine is `apps/api/src/lib/compute-experiment-results.ts`.
 * Registered by `buildExperimentTools` (experiments.ts) alongside the other experiment tools.
 */

import { z } from "zod";
import { ApiError, type ApiClient } from "../lib/api-client.js";
import { sanitizeUntrustedFields, showUntrusted, INVALID_MARKER } from "../lib/untrust.js";
import { type Tool, defineTool } from "./define.js";
import { segmentBySchema } from "../vendor/experiment-schemas.js";

interface ExperimentResultsEnvelope {
  data: {
    experiment_id: string;
    status: string;
    verdict: string;
    winning_variant_key: string | null;
    population_status: string;
    population_method: string | null;
    srm?: unknown;
    readiness?: { preliminary?: boolean; reasons?: unknown; [k: string]: unknown };
    metrics?: unknown[];
    [k: string]: unknown;
  };
}

// Strings echoed back in the readout. The first four are server enums/ids in the contract but are interpolated into the
// text, so a response that is not what it claims to be (an old API, a proxy) cannot forge a boundary through them.
export const RESULT_FIELDS = [
  "experiment_id",
  "status",
  "verdict",
  "population_status",
  "winning_variant_key",
  "provisional_verdict",
  "readout_state",
  "analysis_label",
  "evidence.method",
  "verdict_reasons.*",
  "guardrails_flagged.*",
  "guardrails_unevaluable.*",
  "population_unavailable_reason",
  "population_method",
  "readiness.reasons.*",
  "metrics.*.event_name",
  "metrics.*.control_key",
  "metrics.*.unit_label",
  "metrics.*.status",
  "metrics.*.inference",
  "metrics.*.direction",
  "metrics.*.status_reason",
  "metrics.*.variants.*.variant_key",
  "metrics.*.guardrail.breached_variant_keys.*",
  "metrics.*.guardrail.arms.*.variant_key",
  "metrics.*.segments.status",
  "metrics.*.segments.values.*.value",
  "metrics.*.segments.values.*.bucket",
  "metrics.*.segments.values.*.arms.*.variant_key",
  "metrics.*.segments.values.*.underpowered_reasons.*",
  "health_guardrails.*.guardrail",
  "health_guardrails.*.unit",
  "health_guardrails.*.direction",
  "health_guardrails.*.control_key",
  "health_guardrails.*.status",
  "health_guardrails.*.status_reason",
  "health_guardrails.*.arms.*.variant_key",
  "health_guardrails.*.arms.*.withheld",
  "segment_by",
  "segment_attributes.*.key",
  "srm.arms.*.variant_key",
  "killed_windows.*.start",
  "killed_windows.*.end",
  "killed_windows.*.scope",
];

/** Segments printed per metric; the rest are counted ("and N more"), the full list is in structuredContent. */
const MAX_SEGMENTS_TEXT = 10;

/** Facts only, one line per segmented metric: per segment, n per arm, an explicit marker when the outcomes were withheld, the smallest q across arms, and the underpowered reasons as given. */
function segmentFacts(metrics: Record<string, unknown>[]): string {
  const lines: string[] = [];
  for (const m of metrics) {
    const seg = m.segments;
    if (seg === null || typeof seg !== "object" || Array.isArray(seg)) continue;
    const { status, values } = seg as { status?: unknown; values?: unknown };
    if (!Array.isArray(values) || values.length === 0) {
      lines.push(`${show(m.event_name)} segments ${show(status)}`);
      continue;
    }
    const parts = values.flatMap((v: unknown) => {
      if (v === null || typeof v !== "object") return [];
      const { value, bucket, arms, underpowered_reasons, suppressed } = v as Record<
        string,
        unknown
      >;
      // A withheld small cell: no counts exist to print.
      if (suppressed === true)
        return [`segment ${bucket === "other" ? "other" : show(value)}: <5 people (withheld)`];
      const label =
        bucket === "other"
          ? "other"
          : value === null || value === undefined
            ? show(bucket)
            : show(value);
      const armList = Array.isArray(arms) ? arms : [];
      const ns = armList
        .map((a) => {
          const arm = (a ?? {}) as Record<string, unknown>;
          return `${show(arm.variant_key)}=${typeof arm.n === "number" ? arm.n : "?"}`;
        })
        .join(" ");
      const qs = armList
        .map((a) => (a as Record<string, unknown>)?.q_value)
        .filter((q): q is number => typeof q === "number");
      const reasons = Array.isArray(underpowered_reasons) ? underpowered_reasons : [];
      // The server flags an arm whose outcomes the small-cell rule hides; the marker never infers it from a null value.
      const withheld = armList.some((a) => (a as Record<string, unknown>)?.withheld === true);
      return [
        `segment ${label}: n ${ns}${withheld ? ", outcomes withheld (<5 per arm)" : ""}${qs.length ? `, min q across arms ${Math.min(...qs).toPrecision(3)}` : ""}` +
          `${reasons.length ? `, underpowered(${reasons.map(show).join(", ")})` : ""}`,
      ];
    });
    const more =
      parts.length > MAX_SEGMENTS_TEXT ? `; and ${parts.length - MAX_SEGMENTS_TEXT} more` : "";
    lines.push(
      `${show(m.event_name)} segments ${show(status)}: ${parts.slice(0, MAX_SEGMENTS_TEXT).join("; ")}${more}`,
    );
  }
  return lines.join(" | ");
}

/**
 * `value×n` per distinct string, in first-seen order, each value wrapped as untrusted; any string the API sends is shown
 * (nothing is dropped for being unknown). A non-string or empty value is counted in an explicit invalid bucket, so the
 * text never reads as if that entry carried a real value.
 */
function tally(values: unknown[], width = 40): string {
  const counts = new Map<string, number>();
  for (const v of values) {
    const k = showUntrusted(v, width);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const entries = [...counts].map(([k, n]) => `${k}×${n}`);
  return entries.length > 10
    ? `${entries.slice(0, 10).join(", ")}, and ${entries.length - 10} more kinds`
    : entries.join(", ");
}

const show = (v: unknown): string => showUntrusted(v, 60);

/**
 * Facts only, one entry per release-health guardrail metric: its status (with the reason when unavailable) and, per arm,
 * the value, the delta vs control with its interval, and an explicit marker when the rate was withheld. No reading of
 * the numbers (no "better", "worse", "regressed"): the direction is a field, not a conclusion. An absent field prints nothing.
 */
function healthFacts(guardrails: unknown): string {
  if (guardrails === undefined) return "";
  if (!Array.isArray(guardrails)) return " health_guardrails: [invalid: not an array].";
  const num = (v: unknown, d = 2) => (typeof v === "number" ? v.toFixed(d) : "none");
  const entries = guardrails.flatMap((g: unknown) => {
    if (g === null || typeof g !== "object") return [];
    const { guardrail, status, status_reason, unit, arms } = g as Record<string, unknown>;
    const head = `${show(guardrail)} (${show(unit)}) ${show(status)}${typeof status_reason === "string" ? ` (${show(status_reason)})` : ""}`;
    const armList = Array.isArray(arms) ? arms : [];
    if (armList.length === 0) return [head];
    const parts = armList.map((a: unknown) => {
      const r = (a ?? {}) as Record<string, unknown>;
      const ci = Array.isArray(r.confidence_interval)
        ? `, interval [${num(r.confidence_interval[0])}, ${num(r.confidence_interval[1])}]`
        : "";
      const delta =
        typeof r.delta_vs_control === "number" ? `, delta ${num(r.delta_vs_control)}${ci}` : "";
      const withheld = typeof r.withheld === "string" ? `, withheld (${show(r.withheld)})` : "";
      return `${show(r.variant_key)}=${num(r.value)} over ${num(r.sessions, 0)} sessions, ${num(r.people, 0)} people${delta}${withheld}`;
    });
    return [`${head}: ${parts.join("; ")}`];
  });
  return entries.length
    ? ` Health guardrail metrics (no thresholds applied): ${entries.join(" | ")}.`
    : "";
}

/** The API's kill-window caps (`apps/api/src/lib/experiment-kill-windows.ts`); a drift test there pins these. */
const MAX_KILL_WINDOWS = 50;
const MAX_KILL_ROWS = 10_000;

/** Facts only: how many kill windows the API reports and their scopes. An absent field (an older API) prints nothing. */
function killedWindowsText(
  windows: unknown,
  populationStatus: unknown,
  unavailableReason: unknown,
): string {
  // Over the cap the API computed nothing: no event was excluded, and the listed windows are not all of them.
  if (unavailableReason === "too_many_kill_windows")
    return ` Kill windows: more than ${MAX_KILL_WINDOWS} periods or ${MAX_KILL_ROWS} kills; readout unavailable, nothing excluded.`;
  if (windows === undefined) return "";
  if (!Array.isArray(windows)) return " killed_windows: [invalid: not an array].";
  if (windows.length === 0) return "";
  const scopes = tally(windows.map((w) => (w as Record<string, unknown> | null)?.scope));
  // Only a computed readout excluded anything.
  if (populationStatus !== "available")
    return ` Kill windows: ${windows.length} (scope: ${scopes}).`;
  return ` Kill windows excluded from exposures and outcomes: ${windows.length} (scope: ${scopes}).`;
}

// An absent `readiness` (an API without it) prints nothing. A present container that is not an object (a string, an
// array, null) prints unknown; inside an object, `preliminary` undefined prints nothing and any non-boolean unknown.
function preliminaryText(readiness: unknown): string {
  if (readiness === undefined) return "";
  if (readiness === null || typeof readiness !== "object" || Array.isArray(readiness))
    return " (preliminary unknown)";
  const v = (readiness as { preliminary?: unknown }).preliminary;
  if (v === true) return " (preliminary)";
  if (v === false || v === undefined) return "";
  return " (preliminary unknown)";
}

/**
 * Facts from the EX-9b readout fields: `readout_state`, the evidence method, `analysis_label`, and a provisional
 * verdict, always labelled provisional (the API sets one under any cap: provisional, capped, guardrail_breach…);
 * "readiness not met" is added only when readiness says so. Each absent field (an older API) prints nothing.
 */
function readoutFacts(r: ExperimentResultsEnvelope["data"]): string {
  const parts: string[] = [];
  if (r.readout_state !== undefined && r.readout_state !== null)
    parts.push(`readout_state ${show(r.readout_state)}`);
  const evidence = r.evidence as { method?: unknown } | null | undefined;
  if (evidence && typeof evidence === "object" && evidence.method !== undefined)
    parts.push(`evidence method ${show(evidence.method)}`);
  if (r.analysis_label !== undefined && r.analysis_label !== null)
    parts.push(`analysis_label ${show(r.analysis_label)}`);
  if (typeof r.provisional_verdict === "string" && r.provisional_verdict !== "") {
    const reasons = Array.isArray(r.readiness?.reasons) ? r.readiness.reasons : [];
    const label =
      r.readiness?.preliminary === true
        ? ` (provisional: may change; readiness not met${reasons.length ? `: ${reasons.map(show).join(", ")}` : ""})`
        : " (provisional: may change)";
    parts.push(`provisional_verdict ${show(r.provisional_verdict)}${label}`);
  }
  return parts.length ? ` ${parts.join("; ")}.` : "";
}

// SrmResultResponse (api-contracts.ts) minus `unverifiable`, which is optional here because an older API lacks it.
const SrmShape = z.object({
  mismatch: z.boolean(),
  chi_square: z.number(),
  df: z.number(),
  p_value: z.number(),
  arms: z.array(z.unknown()),
  unverifiable: z.boolean().optional(),
});

/** Fails closed: only an absent/null srm gives n/a; a value must have mismatch boolean, chi_square/df/p_value numbers, arms an array and unverifiable (if present) boolean, else SRM UNKNOWN. */
function srmText(srm: unknown): string {
  if (srm === undefined || srm === null) return "SRM n/a";
  const p = SrmShape.safeParse(srm);
  if (!p.success)
    return "SRM UNKNOWN (the srm value is not in a recognised shape; the split was not verified)";
  if (p.data.mismatch) return "SRM MISMATCH (results invalid)";
  return p.data.unverifiable
    ? "SRM UNVERIFIABLE (assignment split could not be checked)"
    : "SRM ok";
}

export function buildExperimentResultsTool(api: ApiClient): Tool {
  return defineTool({
    name: "experiment_results",
    title: "Read an experiment's results",
    description:
      "Statistical readout for one experiment: per-metric, per-variant sample size, value, confidence interval, p-value, lift, " +
      "Bayesian probability and `cuped_applied` (always false today: no CUPED adjustment is applied), plus the per-experiment `verdict` (and `provisional_verdict`, `verdict_reasons`, `winning_variant_key`). " +
      "The numbers come from a randomized experiment (deterministic hash assignment), so a significant difference is causal evidence, " +
      "but only when the validity fields hold: check `srm.mismatch` (true = assignment is broken, results invalid), `population_status` " +
      "(`available` | `unavailable` | `error`, with `population_unavailable_reason`), `readiness.preliminary` and `guardrails_flagged`. " +
      "`population_method` marks how the population was built and is PROVISIONAL: it proves the assignment claim matches the hash, not that the subject saw the treatment. " +
      "Each metric carries `status` (`ok` = computed; anything else, such as `unsupported_metric` or `insufficient_sample`, means no significance test and no verdict for that metric, though descriptive numbers such as n (and, depending on the metric type and arm, other counts or the control arm's observed value) may still be present: read them as given, not as a result) and `inference`, the procedure behind its p-value (`none` = no significance test was run for that metric; new procedures can appear). " +
      `In the text, an \`srm\` that is not the documented shape reads SRM UNKNOWN, and a metric status that is missing, empty or not a string is shown as ${INVALID_MARKER}. ` +
      "Returned as the API computes it; nothing is added or inferred here. 400 NO_DATA if the experiment has not been started; 404 if unknown. " +
      "Optional `segment_by` (one enrolment-attribute key), available only when the server enables segments (a server with segments off answers the plain readout and says so), adds `metrics[].segments`: per attribute value, n per arm, and where shown a value, confidence interval, lift, p-value and a Benjamini-Hochberg q-value across the segments of that metric, a minimum detectable effect, and `underpowered_reasons`. Segments are exploratory, never part of the verdict or guardrails, and exclude percentile metrics. " +
      "There is one residual bucket, `other`: every value beyond the 20 most common, every value held by fewer than 5 people, and the people with no value (no enrolment, no value for the attribute, erased). Its confidence interval, lift, relative lift, p-value, q-value, `is_significant` and `method` are null (a mixture, not a population). An `other` under 5 people in total is withheld (`suppressed`, no counts). " +
      "Per-arm withholding: an arm with any segment cell of 1-4 people, or any segment cell where 1-4 people converted (for share-above metrics, people above the threshold), is flagged `withheld: true` and has `value` null in every segment row of that metric; the cells counted include the merged `other` cell. An arm with any cell of 1-4 people also reads `n: 0` in every cell of that metric, so `n: 0` alone does not mean withheld: `withheld` is the flag. While any arm of the metric is withheld, no arm carries a confidence interval, lift, p-value, q-value, `is_significant` or `method`, `mde_relative` is null, `underpowered` is true and `underpowered_reasons` is `[]`. `inference_withheld` is the `segments.status` of a metric (not the metric `status`) when the engine verdict is `srm_invalid` or `error`, SRM is a mismatch or unverifiable, or the metric ran no significance test. " +
      "`segment_attributes` is filled only on a request that sends `segment_by` (a plain readout returns `[]`); an unrecognised key returns `unknown_attribute` with the keys that exist. " +
      `\`killed_windows\` lists the periods a flag bound to the experiment was killed (\`start\`, \`end\` null while still killed, \`scope\` \`environment\` | \`project\`); events inside them are excluded from exposures and outcomes. Overlapping or adjacent kills are one period; its \`scope\` is \`project\` when any kill in it was project-wide. More than ${MAX_KILL_WINDOWS} periods, or more than ${MAX_KILL_ROWS} kills, makes the readout \`unavailable\` with reason \`too_many_kill_windows\`. ` +
      "Requires a secret API key with viewer role. Use experiment_get for the definition.",
    inputSchema: z.object({
      id: z.string().uuid().describe("Experiment UUID."),
      segment_by: segmentBySchema
        .optional()
        .describe(
          "One enrolment attribute key to break each metric down by. Available only when the server enables segments; otherwise the plain readout is returned. `segment_attributes` lists the keys only on a request that sends `segment_by`; an unrecognised key answers `unknown_attribute`. Segments are exploratory: they never change the verdict.",
        ),
    }),
    async handler({ id, segment_by }) {
      const path = `/v1/experiments/${id}/results`;
      // A server with segments off answers 501 segments_not_enabled: fall back to the plain readout.
      let notEnabled = false;
      let res: ExperimentResultsEnvelope;
      try {
        res = await (segment_by
          ? api.get<ExperimentResultsEnvelope>(path, { segment_by })
          : api.get<ExperimentResultsEnvelope>(path));
      } catch (e) {
        if (
          !(
            segment_by &&
            e instanceof ApiError &&
            e.status === 501 &&
            e.code === "segments_not_enabled"
          )
        )
          throw e;
        notEnabled = true;
        res = await api.get<ExperimentResultsEnvelope>(path);
      }
      const r = res.data;
      const winner =
        r.winning_variant_key !== null && r.winning_variant_key !== undefined
          ? ` winner ${showUntrusted(r.winning_variant_key, 200)}`
          : "";
      const srm = srmText(r.srm);
      const metricList = Array.isArray(r.metrics) ? r.metrics : [];
      const metrics = metricList.filter(
        (m): m is Record<string, unknown> =>
          m !== null && typeof m === "object" && !Array.isArray(m),
      );
      const metricCount = metrics.length;
      const malformed = metricList.length - metricCount;
      // A status_reason (when the API names one) rides with its status, so "insufficient_sample" is not read as "needs more data".
      const notOk = tally(
        metrics
          .filter((m) => m.status !== "ok")
          .map((m) =>
            typeof m.status === "string" && typeof m.status_reason === "string" && m.status_reason
              ? `${m.status} (${m.status_reason})`
              : m.status,
          ),
        100,
      );
      // `inference` is optional in the contract, so an absent one is skipped; `status` is required, so a missing one is bucketed as invalid.
      const inference = tally(
        metrics.map((m) => m.inference).filter((i) => i !== undefined && i !== null),
      );
      const metricsText = Array.isArray(r.metrics)
        ? `${metricCount} metric${metricCount === 1 ? "" : "s"}${malformed ? ` (${malformed} malformed entr${malformed === 1 ? "y" : "ies"} ignored)` : ""}`
        : "metrics: [invalid: not an array]";
      const segText = segmentFacts(metrics);
      const killText = killedWindowsText(
        r.killed_windows,
        r.population_status,
        r.population_unavailable_reason,
      );
      const healthText = healthFacts(r.health_guardrails);
      const readoutText = readoutFacts(r);
      // An API older than `segment_by` omits the key; a current one answers null when the readout is unavailable. Only absence means "may not support it".
      const segmentNote = notEnabled
        ? " segments are not enabled on this server, so NO segments were computed; this is the plain readout."
        : segment_by === undefined || r.segment_by === segment_by
          ? ""
          : !Object.hasOwn(r, "segment_by")
            ? " ⚠ segment_by is missing from the response: this Sheepit API may not support segment_by yet, so NO segments were computed."
            : r.segment_by === null
              ? " ⚠ segment_by came back null: the readout is not available, so NO segments were computed."
              : ` ⚠ the response says segment_by is ${showUntrusted(r.segment_by, 64)}, not what was sent; no segments for the requested key.`;
      sanitizeUntrustedFields(r, RESULT_FIELDS);
      return {
        content: [
          {
            type: "text",
            text:
              `Experiment ${show(r.experiment_id)} (${show(r.status)}) — verdict ${show(r.verdict)}${winner}; population ${show(r.population_status)}` +
              `${preliminaryText(r.readiness)}; ${srm}; ${metricsText}.${readoutText}` +
              `${notOk ? ` Metrics without a significance test or verdict (status): ${notOk}.` : ""}` +
              `${inference ? ` Significance procedure (inference): ${inference}.` : ""}${segText ? ` Segments (exploratory, not part of the verdict): ${segText}.` : ""}${segmentNote}${killText}${healthText} Full readout in structuredContent.`,
          },
        ],
        structuredContent:
          segment_by === undefined
            ? { results: r }
            : { results: r, segment_by_applied: segmentNote === "" },
      };
    },
  });
}
