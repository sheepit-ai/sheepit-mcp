/**
 * EX-3 (Docs/Technical/experiments-v1/api-and-mcp.md §3): the experiment lifecycle and sizing tools, each a thin
 * wrapper over one existing `/v1/experiments` route (secret key; the API owns every rule):
 *
 *   experiment_power  → POST /v1/experiments/power        (viewer; a calculation, writes nothing)
 *   experiment_start  → POST /v1/experiments/:id/start    (editor; draft|paused → running)
 *   experiment_pause  → POST /v1/experiments/:id/pause    (editor; running → paused)
 *   experiment_resume → POST /v1/experiments/:id/resume   (editor; paused → running)
 *
 * `planRefusal` turns the plan / guardian refusals into fact-only text (memory `mcp-output-text-facts-only`): the
 * API's own message carries advice ("Otherwise choose…"), so it is not echoed. Per guardrails-engine.md §4a a
 * guardian-paused experiment is resumed only by a human admin with a guardrail acknowledgement; no API code emits
 * `guardian_hold` / `human_admin_required` yet (GR-1b), so start / resume only map those 403 codes if they arrive.
 * These tools never send an acknowledgement and have no input for it.
 */

import { z } from "zod";
import { ApiError, type ApiClient } from "../lib/api-client.js";
import { sanitizeUntrustedFields, showUntrusted, INVALID_NUMBER_MARKER } from "../lib/untrust.js";
import { experimentPowerSchema } from "../vendor/index.js";
import { type Tool, type ToolHandlerResult, defineTool } from "./define.js";

const PERCENTILE_FACT =
  "a primary metric is a percentile (p50, p75, p95, p99) and analysis_method is sequential (an omitted analysis_method is sequential on create). " +
  "The sequential method has no significance test for a percentile metric.";
const GUARDIAN_FACT =
  "the API refused the request as held by a guardrail action (the guardian). This tool sends no guardrail acknowledgement.";

/** Fact text per refusal code. The 403 codes count only on start / resume, where a guardian hold is what they mean. */
const FACTS: Record<string, { status: number; fact: string; guardian?: true }> = {
  percentile_primary_requires_fixed_horizon: { status: 422, fact: PERCENTILE_FACT },
  fixed_horizon_requires_plan: {
    status: 422,
    fact: "analysis_method is fixed_horizon and target_end_date and target_n_per_arm are not both set; a fixed_horizon experiment needs both to start.",
  },
  fixed_horizon_end_date_passed: {
    status: 422,
    fact: "analysis_method is fixed_horizon and target_end_date is not in the future.",
  },
  analysis_method_locked: {
    status: 409,
    fact: "the experiment has started; analysis_method cannot change from sequential to fixed_horizon after start.",
  },
  guardian_hold: { status: 403, fact: GUARDIAN_FACT, guardian: true },
  human_admin_required: { status: 403, fact: GUARDIAN_FACT, guardian: true },
};

/**
 * The fact-only result for a known plan / guardian refusal, or null (the caller rethrows, and the shared error path
 * renders it). `prefix` names what did not happen ("Not created"); `guardianCodes` is true only on start / resume.
 */
export function planRefusal(
  err: unknown,
  prefix: string,
  guardianCodes = false,
): ToolHandlerResult | null {
  if (!(err instanceof ApiError)) return null;
  const f = Object.hasOwn(FACTS, err.code) ? FACTS[err.code] : undefined;
  if (!f || f.status !== err.status || (f.guardian && !guardianCodes)) return null;
  return {
    content: [{ type: "text", text: `${prefix} (${err.status} ${err.code}): ${f.fact}` }],
    structuredContent: { error: { status: err.status, code: err.code } },
    isError: true,
  };
}

const showNumber = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : INVALID_NUMBER_MARKER;

const idSchema = z.string().uuid().describe("Experiment UUID.");
const reasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .optional()
  .describe("Optional note recorded with the change (1-500 characters).");

interface TransitionEnvelope {
  data: { id?: unknown; status?: unknown; started_at?: unknown };
}

const TRANSITION_FIELDS = ["id", "status", "started_at"];

function transitionResult(verb: string, res: TransitionEnvelope): ToolHandlerResult {
  const d = res.data ?? {};
  const started =
    d.started_at === undefined
      ? ""
      : `, started_at ${d.started_at === null ? "none" : showUntrusted(d.started_at, 40)}`;
  const text = `✓ ${verb} experiment ${showUntrusted(d.id, 64)}: status ${showUntrusted(d.status, 40)}${started}.`;
  sanitizeUntrustedFields(d, TRANSITION_FIELDS);
  return { content: [{ type: "text", text }], structuredContent: { experiment: d } };
}

// Enum / timestamp strings the power text interpolates; sanitised in structuredContent too.
const POWER_FIELDS = [
  "metric_type",
  "unavailable_reason",
  "as_of",
  "baseline.window_start",
  "baseline.window_end",
  "params.analysis_method",
  "plan.analysis_method",
  "plan.direction_sized",
  "plan.unreachable_reason",
  "mde_by_week.*.direction",
];

interface PowerEnvelope {
  data: {
    baseline?: { subjects?: unknown; lookback_days?: unknown; daily_eligible_subjects?: unknown };
    sampled?: unknown;
    params?: Record<string, unknown>;
    plan?: Record<string, unknown> | null;
    unavailable_reason?: unknown;
    [k: string]: unknown;
  };
}

function powerText(d: PowerEnvelope["data"], mdeSent: boolean): string {
  const p = d.params ?? {};
  const b = d.baseline ?? {};
  const head =
    `Power (analysis_method ${showUntrusted(p.analysis_method, 40)}, arms ${showNumber(p.arms)}, alpha ${showNumber(p.alpha)}, ` +
    `power ${showNumber(p.power)}, traffic_pct ${showNumber(p.traffic_pct)}, weeks ${showNumber(p.weeks)}): ` +
    `baseline ${showNumber(b.subjects)} subjects over ${showNumber(b.lookback_days)} days` +
    `${d.sampled === true ? " (sampled)" : ""}.`;
  const plan = d.plan;
  const planText =
    plan && typeof plan === "object"
      ? ` Plan for mde_relative ${showNumber(plan.mde_relative)}: n_control ${showNumber(plan.n_control)}, n_treatment ${showNumber(plan.n_treatment)}, ` +
        `direction_sized ${showUntrusted(plan.direction_sized, 40)}, days_needed ${plan.days_needed === null ? "none" : showNumber(plan.days_needed)}, ` +
        `days_if_effect_1_5x_mde ${plan.days_if_effect_1_5x_mde === null || plan.days_if_effect_1_5x_mde === undefined ? "none" : showNumber(plan.days_if_effect_1_5x_mde)}` +
        `${typeof plan.unreachable_reason === "string" ? `, unreachable_reason ${showUntrusted(plan.unreachable_reason, 60)}` : ""}.`
      : mdeSent
        ? " No plan."
        : " No plan: mde_relative was not sent.";
  const unavailable =
    typeof d.unavailable_reason === "string"
      ? ` unavailable_reason ${showUntrusted(d.unavailable_reason, 60)}.`
      : "";
  return `${head}${planText}${unavailable} Full response (mde_by_week, baseline) in structuredContent.`;
}

export function buildExperimentLifecycleTools(api: ApiClient): Tool[] {
  return [
    defineTool({
      name: "experiment_power",
      title: "Size an experiment (power calculator)",
      description:
        "Sample size and duration for a planned experiment, from this project's own event baseline over the last `lookback_days` (7-56, default 28), " +
        "in the environment of the API key (the route takes no environment input). Writes nothing. " +
        "metric: {type: conversion|count, event_name} | {type: sum, event_name, aggregation_field} | {type: ratio, numerator, denominator}; " +
        "average, share_above and percentile metrics are not sized. Optional audience (max 20 of {field: platform|country|app_version|os_version, op: eq|neq|in|not_in, values}). " +
        "mde_relative (> 0, max 10; 0.05 = a 5% rise or fall) adds a `plan` with n_control, n_treatment, days_needed and, for sequential, days_if_effect_1_5x_mde; " +
        "omit it for the minimum detectable effect by week (`mde_by_week`) only. " +
        "analysis_method: sequential (default; always-valid, readable at any look, about 1.92x the fixed n) or fixed (valid only at the planned horizon). " +
        "arms (2-10, default 2): alpha is split across the treatment arms. Also power (0.5-0.99, default 0.8), alpha (0.001-0.2, default 0.05), " +
        "allocation_ratio (treatment/control, default 1), traffic_pct (default 100), weeks (1-12, default 8). Unknown fields are refused. " +
        "Requires a secret API key with viewer role; 402 when the daily query cap is used up, 408 when the baseline query times out.",
      inputSchema: experimentPowerSchema,
      async handler(input) {
        const res = await api.post<PowerEnvelope>("/v1/experiments/power", input);
        const text = powerText(res.data, input.mde_relative !== undefined);
        sanitizeUntrustedFields(res.data, POWER_FIELDS);
        return { content: [{ type: "text", text }], structuredContent: { power: res.data } };
      },
    }),

    defineTool({
      name: "experiment_start",
      title: "Start an experiment",
      annotations: { idempotentHint: false },
      description:
        "Start a draft experiment, or restart a paused one (status becomes `running`; subjects are bucketed from then on). " +
        "Refusals: 422 fixed_horizon_requires_plan (analysis_method fixed_horizon without both target_end_date and target_n_per_arm), " +
        "422 fixed_horizon_end_date_passed, 422 percentile_primary_requires_fixed_horizon (a percentile primary metric with analysis_method sequential), " +
        "400 INVALID_VARIANTS / INVALID_WEIGHTS / MISSING_PRIMARY_METRIC, 409 INVALID_STATUS (not draft or paused), 402 PREVIEW_LIMIT_EXCEEDED (daily write cap). " +
        "If the API refuses with 403 guardian_hold or human_admin_required (an experiment paused by a guardrail action, the guardian), the tool reports that refusal as an error; this tool has no guardrail acknowledgement input. " +
        "Requires a secret API key with editor role.",
      inputSchema: z.object({ id: idSchema }).strict(),
      async handler({ id }) {
        try {
          return transitionResult(
            "Started",
            await api.post<TransitionEnvelope>(`/v1/experiments/${id}/start`),
          );
        } catch (err) {
          const refusal = planRefusal(err, "Not started", true);
          if (refusal) return refusal;
          throw err;
        }
      },
    }),

    defineTool({
      name: "experiment_pause",
      title: "Pause a running experiment",
      description:
        "Pause a running experiment (status becomes `paused`; no new subjects are bucketed into it). Pausing a paused experiment repeats the cache refresh and changes nothing else. " +
        "409 INVALID_STATUS for any other status; 500 FANOUT_FAILED means the status changed but caches were not refreshed (retry the same request). " +
        "Requires a secret API key with editor role.",
      inputSchema: z.object({ id: idSchema, reason: reasonSchema }).strict(),
      async handler({ id, reason }) {
        return transitionResult(
          "Paused",
          await api.post<TransitionEnvelope>(
            `/v1/experiments/${id}/pause`,
            reason ? { reason } : {},
          ),
        );
      },
    }),

    defineTool({
      name: "experiment_resume",
      title: "Resume a paused experiment",
      description:
        "Resume a paused experiment (status becomes `running`). Resuming a running experiment repeats the cache refresh and changes nothing else. " +
        "If the API refuses with 403 guardian_hold or human_admin_required (an experiment paused by a guardrail action, the guardian), the tool reports that refusal as an error; this tool has no guardrail acknowledgement input. " +
        "409 INVALID_STATUS for any other status; 402 PREVIEW_LIMIT_EXCEEDED (daily write cap); 500 FANOUT_FAILED means the status changed but caches were not refreshed (retry the same request). " +
        "Requires a secret API key with editor role.",
      inputSchema: z.object({ id: idSchema, reason: reasonSchema }).strict(),
      async handler({ id, reason }) {
        try {
          return transitionResult(
            "Resumed",
            await api.post<TransitionEnvelope>(
              `/v1/experiments/${id}/resume`,
              reason ? { reason } : {},
            ),
          );
        } catch (err) {
          const refusal = planRefusal(err, "Not resumed", true);
          if (refusal) return refusal;
          throw err;
        }
      },
    }),
  ];
}
