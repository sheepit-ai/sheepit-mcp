/**
 * EX-24 (Docs/Technical/experiments-v1/api-and-mcp.md §3): ending an experiment, two thin wrappers over existing routes.
 *
 *   experiment_end_preview → GET  /v1/experiments/:id/end-preview  (viewer; read-only)
 *   experiment_end         → GET  the same preview first, then POST /v1/experiments/:id/end  (editor; secret key)
 *
 * `experiment_end` sends the `preview_hash` of the preview it read (or the one the caller passes) and returns that
 * preview's consequences for the chosen option. A 409 `preview_stale` is reported as such and never retried. The
 * tools hold no rule of their own; every refusal comes from the API. Text states what the API returned and nothing
 * else (memory `mcp-output-text-facts-only`); values, keys and notes are customer content and are wrapped.
 */

import { z } from "zod";
import { ApiError, type ApiClient } from "../lib/api-client.js";
import { sanitizeUntrustedFields, showUntrusted } from "../lib/untrust.js";
import { experimentEndInputSchema } from "../vendor/index.js";
import { type Tool, type ToolHandlerResult, defineTool } from "./define.js";
import { invisibleKinds, valueText } from "./experiment-flags.js";

const optionName = z.enum(["ship", "rollback", "stop", "keep_running", "extend"]);
const scopeName = z.enum(["environment", "audience"]);

const previewOption = z
  .object({
    option: optionName,
    variant_key: z.string().nullable(),
    scope: scopeName.nullable(),
    available: z.boolean(),
    unavailable_reason: z.enum(["no_bound_flags", "binding_incomplete", "blocked"]).nullable(),
    requires_acknowledgement: z.boolean(),
    audience_drift: z
      .object({ drifted: z.number(), checked: z.number(), truncated: z.boolean() })
      .passthrough()
      .nullable(),
    arms: z.array(
      z
        .object({
          variant_key: z.string(),
          is_control: z.boolean(),
          exposed_subjects: z.number().nullable(),
          flags: z.array(
            z
              .object({
                flag_key: z.string(),
                value_now: z.unknown(),
                value_after: z.unknown(),
                source_after: z.enum([
                  "kill_switch",
                  "rule",
                  "experiment",
                  "pin",
                  "rollout",
                  "default",
                ]),
                value_after_outside_audience: z.unknown().optional(),
              })
              .passthrough(),
          ),
        })
        .passthrough(),
    ),
  })
  .passthrough();

const previewSchema = z
  .object({
    experiment_id: z.string(),
    experiment_key: z.string(),
    status: z.string(),
    environment_id: z.string(),
    no_bound_flags: z.boolean(),
    population: z.object({ status: z.string(), reason: z.string().nullable() }).passthrough(),
    bound_flags: z.array(
      z
        .object({
          flag_key: z.string(),
          flag_status: z.string(),
          binding_complete: z.boolean(),
        })
        .passthrough(),
    ),
    blockers: z.array(
      z
        .object({
          kind: z.string(),
          flag_key: z.string(),
          rollout_id: z.string().nullable(),
          rollout_status: z.string().nullable(),
        })
        .passthrough(),
    ),
    siblings: z.array(
      z
        .object({ experiment_key: z.string(), flag_key: z.string(), precedence: z.number() })
        .passthrough(),
    ),
    options: z.array(previewOption),
    preview_hash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .passthrough();
type Preview = z.infer<typeof previewSchema>;
type PreviewOption = z.infer<typeof previewOption>;

const endSchema = z
  .object({
    experiment_id: z.string(),
    status: z.string(),
    decision: z.enum(["ship", "rollback", "stop"]),
    variant_key: z.string().nullable(),
    scope: scopeName.nullable(),
    ended_at: z.string(),
    decided_by: z.string().nullable(),
    decided_actor_kind: z.string().nullable(),
    pins: z.array(z.object({ flag_id: z.string(), rollout_id: z.string() }).passthrough()),
    already_ended: z.boolean(),
  })
  .passthrough();

const PREVIEW_FIELDS = [
  "experiment_id",
  "experiment_key",
  "status",
  "environment_id",
  "population.reason",
  "bound_flags.*.flag_key",
  "bound_flags.*.flag_status",
  "bound_flags.*.arm_values.*.variant_key",
  "bound_flags.*.rules.*.conditions.*.field",
  "bound_flags.*.rules.*.conditions.*.op",
  "bound_flags.*.rules.*.conditions.*.values",
  "blockers.*.flag_key",
  "blockers.*.rollout_status",
  "siblings.*.experiment_key",
  "siblings.*.flag_key",
  "siblings.*.arms.*.variant_key",
  "options.*.variant_key",
  "options.*.arms.*.variant_key",
  "options.*.arms.*.flags.*.flag_key",
];
const END_FIELDS = ["experiment_id", "status", "variant_key", "decided_by", "decided_actor_kind"];

/** Fact text per refusal code of `POST /:id/end` (status must match). */
const END_REFUSALS: Record<string, { status: number; fact: string }> = {
  preview_stale: {
    status: 409,
    fact: "preview_hash no longer matches the current end preview; the experiment was not ended and this tool did not retry.",
  },
  conflicting_rollout: {
    status: 409,
    fact: "a rollout applies to a bound flag; the experiment was not ended.",
  },
  already_ended: {
    status: 409,
    fact: "the experiment already ended with a different decision.",
  },
  INVALID_STATUS: { status: 409, fact: "the experiment status is not running or paused." },
  no_bound_flags: { status: 422, fact: "the experiment has no bound flag to pin." },
  binding_incomplete: {
    status: 422,
    fact: "a bound flag has no value for every arm.",
  },
  no_audience: { status: 422, fact: "the experiment has no audience conditions." },
  invalid_audience: {
    status: 422,
    fact: "the experiment's stored audience conditions are invalid.",
  },
  acknowledge_reversion_required: {
    status: 422,
    fact: "option stop needs acknowledge_reversion true.",
  },
  human_admin_required: {
    status: 403,
    fact: "shipping an arm in guardrail breach, or on a guardian-paused experiment, needs a human admin session; this tool is not one.",
  },
};

/** Fact-only result for a known refusal, or null (the caller rethrows into the shared error path). */
export function knownRefusal(
  err: unknown,
  prefix: string,
  table: Record<string, { status: number; fact: string }>,
): ToolHandlerResult | null {
  if (!(err instanceof ApiError)) return null;
  const f = Object.hasOwn(table, err.code) ? table[err.code] : undefined;
  if (!f || f.status !== err.status) return null;
  return {
    content: [{ type: "text", text: `${prefix} (${err.status} ${err.code}): ${f.fact}` }],
    structuredContent: { error: { status: err.status, code: err.code } },
    isError: true,
  };
}

function badShape(what: string, error: z.ZodError, aftermath: string): ToolHandlerResult {
  const paths = [...new Set(error.issues.map((i) => i.path.join(".") || "(root)"))].slice(0, 5);
  return {
    content: [
      {
        type: "text",
        text: `The Sheepit API returned ${what} that does not match its documented shape (${paths.join(", ")}). ${aftermath}`,
      },
    ],
    structuredContent: { error: { code: "invalid_api_response", paths } },
    isError: true,
  };
}

const MAX_LINES = 60;

function optionLines(o: PreviewOption): string[] {
  const drift = o.audience_drift
    ? `, audience_drift ${o.audience_drift.drifted} of ${o.audience_drift.checked} checked${o.audience_drift.truncated ? " (truncated)" : ""}`
    : "";
  const lines = [
    `- ${o.option}${o.variant_key !== null ? ` variant_key ${showUntrusted(o.variant_key, 100)}` : ""}${o.scope !== null ? ` scope ${o.scope}` : ""}: ` +
      `available ${o.available}${o.unavailable_reason !== null ? ` (${o.unavailable_reason})` : ""}, requires_acknowledgement ${o.requires_acknowledgement}${drift}`,
  ];
  for (const a of o.arms) {
    lines.push(
      `    arm ${showUntrusted(a.variant_key, 100)}${a.is_control ? " (control)" : ""}: exposed_subjects ${a.exposed_subjects ?? "none"}`,
    );
    for (const f of a.flags) {
      const outside =
        f.value_after_outside_audience === undefined
          ? ""
          : `, outside audience ${valueText(f.value_after_outside_audience)}`;
      lines.push(
        `      flag ${showUntrusted(f.flag_key, 100)}: now ${valueText(f.value_now)}, after ${valueText(f.value_after)} (source ${f.source_after})${outside}`,
      );
    }
  }
  return lines;
}

function capped(lines: string[]): string {
  return lines.length <= MAX_LINES
    ? lines.join("\n")
    : `${lines.slice(0, MAX_LINES).join("\n")}\n... ${lines.length - MAX_LINES} more lines; full preview in structuredContent.`;
}

function previewHeader(d: Preview): string[] {
  const lines = [
    `End preview for experiment ${showUntrusted(d.experiment_key, 128)} (id ${showUntrusted(d.experiment_id, 64)}): status ${showUntrusted(d.status, 40)}, ` +
      `no_bound_flags ${d.no_bound_flags}, population ${showUntrusted(d.population.status, 40)}${d.population.reason !== null ? ` (${showUntrusted(d.population.reason, 100)})` : ""}, ` +
      `preview_hash ${d.preview_hash}.`,
    `Bound flags: ${d.bound_flags.length}${d.bound_flags.map((f) => ` ${showUntrusted(f.flag_key, 100)} (flag_status ${showUntrusted(f.flag_status, 40)}, binding_complete ${f.binding_complete})`).join(";")}.`,
  ];
  if (d.blockers.length > 0) {
    lines.push(
      `Blockers: ${d.blockers.map((b) => `${showUntrusted(b.kind, 40)} on flag ${showUntrusted(b.flag_key, 100)}${b.rollout_status !== null ? ` (rollout_status ${showUntrusted(b.rollout_status, 40)})` : ""}`).join("; ")}.`,
    );
  }
  if (d.siblings.length > 0) {
    lines.push(
      `Running siblings: ${d.siblings.map((s) => `${showUntrusted(s.experiment_key, 128)} on flag ${showUntrusted(s.flag_key, 100)} (precedence ${s.precedence})`).join("; ")}.`,
    );
  }
  return lines;
}

/** Flag values are customer JSON left untouched; a value holding invisible characters is marked, not altered. */
function finishStructured<T extends object>(d: Preview, extra: T) {
  const invisible = invisibleKinds(d).size > 0;
  sanitizeUntrustedFields(d, PREVIEW_FIELDS);
  return { ...extra, ...(invisible ? { contains_invisible_chars: true } : {}) };
}

const idSchema = z.string().uuid().describe("Experiment UUID.");

export function buildExperimentEndTools(api: ApiClient): Tool[] {
  return [
    defineTool({
      name: "experiment_end_preview",
      title: "Preview ending an experiment",
      description:
        "Read-only. For a running or paused experiment, what each end option would do: per option (ship per non-control arm, rollback, stop; scope environment or audience) and per arm, " +
        "the value every bound flag serves now and after, the exposed subject counts, whether the option is available (unavailable_reason no_bound_flags | binding_incomplete | blocked), " +
        "blockers (other rollouts, draft flags), running sibling experiments on the same flags, and `preview_hash`. " +
        "Changes nothing. 409 INVALID_STATUS when the experiment is not running or paused. Requires a secret API key with viewer role.",
      inputSchema: z.object({ id: idSchema }).strict(),
      async handler({ id }) {
        const raw = await api.get<unknown>(`/v1/experiments/${id}/end-preview`);
        const parsed = z.object({ data: previewSchema }).safeParse(raw);
        if (!parsed.success) {
          return badShape("an end preview", parsed.error, "Nothing was changed (this was a read).");
        }
        const d = parsed.data.data;
        const lines = [...previewHeader(d), "Options:", ...d.options.flatMap(optionLines)];
        const text = capped(lines);
        return {
          content: [{ type: "text", text }],
          structuredContent: finishStructured(d, { end_preview: d }),
        };
      },
    }),

    defineTool({
      name: "experiment_end",
      title: "End an experiment (ship, rollback or stop)",
      annotations: { destructiveHint: true, idempotentHint: true },
      description:
        "Ends a running or paused experiment (status becomes `completed`; it cannot be restarted). " +
        "option: `ship` (with variant_key, a non-control arm) pins that arm's bound flag values; `rollback` pins the control arm's values; `stop` pins nothing and hands users back to each flag's own rules, rollouts and default (needs acknowledge_reversion: true). " +
        "ship and rollback take scope `environment` (default) or `audience`. " +
        "The tool first reads the end preview (see experiment_end_preview), sends that preview's `preview_hash` with the end, and returns the preview's consequences for the chosen option in the result. " +
        "Pass `preview_hash` from an earlier experiment_end_preview to make the end fail with 409 preview_stale if the state moved since you read it; the tool never retries a stale hash. " +
        "Repeating the same decision returns the recorded decision with already_ended true; once the experiment is completed the preview is refused (409 INVALID_STATUS), so the repeat is only sent when `preview_hash` is passed. " +
        "Refusals reported as errors: 409 preview_stale | conflicting_rollout | already_ended | INVALID_STATUS, 422 no_bound_flags | binding_incomplete | no_audience | acknowledge_reversion_required, " +
        "403 human_admin_required (shipping an arm in guardrail breach, or on a guardian-paused experiment, needs a human admin session; this tool is not one). " +
        "Requires a secret API key with editor role. `notes` is stored with the decision (max 4000 characters).",
      inputSchema: experimentEndInputSchema,
      async handler(input) {
        const { id, preview_hash: suppliedHash, ...decision } = input;
        let preview: Preview | null = null;
        try {
          const raw = await api.get<unknown>(`/v1/experiments/${id}/end-preview`);
          const parsed = z.object({ data: previewSchema }).safeParse(raw);
          if (!parsed.success) {
            return badShape(
              "an end preview",
              parsed.error,
              "Nothing was ended: the end was not sent.",
            );
          }
          preview = parsed.data.data;
        } catch (err) {
          // A completed experiment has no preview; a caller-supplied hash still lets the API replay the recorded decision.
          const replayable =
            err instanceof ApiError &&
            err.status === 409 &&
            err.code === "INVALID_STATUS" &&
            suppliedHash !== undefined;
          if (!replayable) {
            const refusal = knownRefusal(
              err,
              "Not ended: the end preview was refused",
              END_REFUSALS,
            );
            if (refusal) return refusal;
            throw err;
          }
        }

        const hash = suppliedHash ?? preview!.preview_hash;
        let raw: unknown;
        try {
          raw = await api.post<unknown>(`/v1/experiments/${id}/end`, {
            ...decision,
            preview_hash: hash,
          });
        } catch (err) {
          const refusal = knownRefusal(err, "Not ended", END_REFUSALS);
          if (refusal) return refusal;
          throw err;
        }
        const parsedEnd = z.object({ data: endSchema }).safeParse(raw);
        if (!parsedEnd.success) {
          return badShape(
            "an end result",
            parsedEnd.error,
            "The end may have been applied: re-read with experiment_get before retrying.",
          );
        }
        const e = parsedEnd.data.data;

        const chosen =
          preview?.options.find(
            (o) =>
              o.option === decision.option &&
              o.variant_key === (decision.variant_key ?? null) &&
              o.scope === (decision.option === "stop" ? null : (decision.scope ?? "environment")),
          ) ?? null;
        const lines = [
          `✓ Ended experiment ${showUntrusted(e.experiment_id, 64)}: status ${showUntrusted(e.status, 40)}, decision ${e.decision}` +
            `${e.variant_key !== null ? `, variant_key ${showUntrusted(e.variant_key, 100)}` : ""}${e.scope !== null ? `, scope ${e.scope}` : ""}, ended_at ${showUntrusted(e.ended_at, 40)}, ` +
            `decided_by ${showUntrusted(e.decided_by, 64)} (${showUntrusted(e.decided_actor_kind, 40)}), pins ${e.pins.length}, already_ended ${e.already_ended}, preview_hash sent ${hash}.`,
          ...(chosen
            ? ["Consequences from the end preview:", ...optionLines(chosen)]
            : [
                preview
                  ? "The end preview had no entry for this option."
                  : e.already_ended
                    ? "No end preview was read (the end preview was refused with 409 INVALID_STATUS); the API returned the recorded decision with already_ended true."
                    : "No end preview was read (the end preview was refused with 409 INVALID_STATUS).",
              ]),
        ];
        sanitizeUntrustedFields(e, END_FIELDS);
        const base = { ended: true, end: e, preview_hash: hash, consequences: chosen };
        return {
          content: [{ type: "text", text: capped(lines) }],
          structuredContent: preview ? finishStructured(preview, base) : base,
        };
      },
    }),
  ];
}
