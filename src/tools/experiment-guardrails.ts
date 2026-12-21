/**
 * EX-24 (Docs/Technical/experiments-v1/api-and-mcp.md §3): experiment guardrails and the project guardrail floor, thin wrappers over
 * existing routes:
 *
 *   experiment_guardrails_get  → GET /v1/experiments/:id/guardrails          (viewer)
 *   experiment_guardrails_set  → PUT /v1/experiments/:id/guardrails          (editor; 200 applied, 202 loosening filed as a request)
 *   guardrail_policy_get       → GET /v1/guardrail-policies?environment_id=  (viewer)
 *   guardrail_exception_list   → GET /v1/guardrail-exceptions                (viewer)
 *
 * There is deliberately no tool for approve, deny, withdraw or the policy PUT: the API refuses every key on approve, deny and the policy
 * PUT (403 human_admin_required), so an agent can never loosen the floor it files requests against. Text states what the API returned
 * and nothing else (memory `mcp-output-text-facts-only`); metric keys, reasons and notes are customer content and are wrapped.
 */

import { z } from "zod";
import type { ApiClient } from "../lib/api-client.js";
import { sanitizeUntrustedFields, showUntrusted, truncateUntrusted } from "../lib/untrust.js";
import {
  experimentGuardrailsSetInputSchema,
  guardrailExceptionListInputSchema,
  guardrailPolicyGetInputSchema,
} from "../vendor/index.js";
import { type Tool, type ToolHandlerResult, defineTool } from "./define.js";
import { knownRefusal } from "./experiment-end.js";

const action = z.enum(["none", "pause", "rollback"]);
const direction = z.enum(["higher_is_better", "lower_is_better"]);
const tier = z.enum(["alert", "action"]);
const effective = <T extends z.ZodTypeAny>(v: T) =>
  z.object({ value: v.nullable(), source: z.string() }).passthrough();

const metricSchema = z
  .object({
    metric_id: z.string(),
    event_name: z.string(),
    metric_type: z.string(),
    metric_key: z.string(),
    is_guardrail: z.boolean(),
    direction: direction.nullable(),
    entity: z.object({
      alert_threshold: z.number().nullable(),
      action_threshold: z.number().nullable(),
      action: action.nullable(),
    }),
    required: z.boolean(),
    effective: z.object({
      alert_threshold: effective(z.number()),
      action_threshold: effective(z.number()),
      action: effective(action),
    }),
    pending_requests: z.array(z.object({ id: z.string(), tier })),
  })
  .passthrough();

const guardrailsSchema = z
  .object({
    experiment_id: z.string(),
    environment_id: z.string(),
    metrics: z.array(metricSchema),
    requests: z
      .array(
        z.object({ id: z.string(), metric_id: z.string(), tier, kind: z.string() }).passthrough(),
      )
      .optional(),
    request_id: z.string().optional(),
  })
  .passthrough();
type Guardrails = z.infer<typeof guardrailsSchema>;

const policySchema = z
  .object({
    id: z.string(),
    environment_id: z.string(),
    metric_key: z.string(),
    direction: direction.nullable(),
    alert_threshold: z.number().nullable(),
    action_threshold: z.number().nullable(),
    action,
    channels: z.array(z.record(z.unknown())),
    updated_at: z.string(),
  })
  .passthrough();

const exceptionSchema = z
  .object({
    id: z.string(),
    subject_type: z.string(),
    subject_id: z.string(),
    metric_key: z.string(),
    environment_id: z.string(),
    tier,
    kind: z.string(),
    removes_floor: z.boolean(),
    current_threshold: z.number().nullable(),
    current_action: action.nullable(),
    requested_threshold: z.number().nullable(),
    requested_action: action.nullable(),
    reason: z.string(),
    status: z.string(),
    expires_at: z.string().nullable(),
    requested_by: z.string(),
    requested_actor_kind: z.string(),
    decided_by: z.string().nullable(),
    decided_at: z.string().nullable(),
    decision_note: z.string().nullable(),
    created_at: z.string(),
  })
  .passthrough();

const GUARDRAIL_FIELDS = [
  "experiment_id",
  "environment_id",
  "metrics.*.metric_id",
  "metrics.*.event_name",
  "metrics.*.metric_type",
  "metrics.*.metric_key",
  "metrics.*.effective.alert_threshold.source",
  "metrics.*.effective.action_threshold.source",
  "metrics.*.effective.action.source",
  "metrics.*.pending_requests.*.id",
  "requests.*.id",
  "requests.*.metric_id",
  "requests.*.kind",
  "request_id",
];
const POLICY_FIELDS = ["*.id", "*.environment_id", "*.metric_key", "*.updated_at"];
const EXCEPTION_FIELDS = [
  "*.id",
  "*.subject_type",
  "*.subject_id",
  "*.metric_key",
  "*.environment_id",
  "*.kind",
  "*.reason",
  "*.status",
  "*.expires_at",
  "*.requested_by",
  "*.requested_actor_kind",
  "*.decided_by",
  "*.decided_at",
  "*.decision_note",
  "*.created_at",
];

/** Fact text per refusal code of `PUT /:id/guardrails` (status must match). */
const SET_REFUSALS: Record<string, { status: number; fact: string }> = {
  exception_reason_required: {
    status: 422,
    fact: "the request loosens below the project floor and sent no reason.",
  },
  exception_intent_conflict: {
    status: 422,
    fact: "removing a required guardrail and loosening its alert threshold are in one request.",
  },
  duplicate_metric_id: { status: 422, fact: "a metric_id appears more than once." },
  exception_request_pending: {
    status: 409,
    fact: "a request for this guardrail is already pending.",
  },
  experiment_ended: { status: 409, fact: "the experiment has ended." },
};

const val = (v: number | string | null) => (v === null ? "none" : String(v));
const tok = (v: string) => truncateUntrusted(v, 60);

function metricLine(m: Guardrails["metrics"][number]): string {
  const e = m.effective;
  const pending =
    m.pending_requests.length > 0
      ? `; pending_requests ${m.pending_requests.map((p) => `${tok(p.id)} (${p.tier})`).join(", ")}`
      : "";
  return (
    `- ${showUntrusted(m.metric_key, 200)} (metric_id ${showUntrusted(m.metric_id, 64)}): is_guardrail ${m.is_guardrail}, direction ${m.direction ?? "none"}, required ${m.required}; ` +
    `entity alert_threshold ${val(m.entity.alert_threshold)}, action_threshold ${val(m.entity.action_threshold)}, action ${val(m.entity.action)}; ` +
    `effective alert_threshold ${val(e.alert_threshold.value)} (source ${tok(e.alert_threshold.source)}), ` +
    `action_threshold ${val(e.action_threshold.value)} (source ${tok(e.action_threshold.source)}), ` +
    `action ${val(e.action.value)} (source ${tok(e.action.source)})${pending}`
  );
}

function guardrailsText(d: Guardrails): string {
  return [
    `Guardrails for experiment ${showUntrusted(d.experiment_id, 64)} (environment ${showUntrusted(d.environment_id, 64)}): ${d.metrics.length} metrics.`,
    ...d.metrics.map(metricLine),
  ].join("\n");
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

const READ_AFTERMATH = "Nothing was changed (this was a read).";
const idSchema = z.string().uuid().describe("Experiment UUID.");

export function buildExperimentGuardrailTools(api: ApiClient): Tool[] {
  return [
    defineTool({
      name: "experiment_guardrails_get",
      title: "Get an experiment's guardrails",
      description:
        "Read-only. Per metric of the experiment: whether it is a guardrail, its direction, the experiment's own alert_threshold, action_threshold and action, " +
        "the effective value of each with its source (entity, project, system or exception:<request id>), whether the project requires it (`required`), and pending exception requests. " +
        "Requires a secret API key with viewer role.",
      inputSchema: z.object({ id: idSchema }).strict(),
      async handler({ id }) {
        const raw = await api.get<unknown>(`/v1/experiments/${id}/guardrails`);
        const parsed = z.object({ data: guardrailsSchema }).safeParse(raw);
        if (!parsed.success) return badShape("guardrails", parsed.error, READ_AFTERMATH);
        const d = parsed.data.data;
        const text = guardrailsText(d);
        sanitizeUntrustedFields(d, GUARDRAIL_FIELDS);
        return { content: [{ type: "text", text }], structuredContent: { guardrails: d } };
      },
    }),

    defineTool({
      name: "experiment_guardrails_set",
      title: "Set an experiment's guardrails (tighten, or file a request)",
      description:
        "Patch guardrail settings per metric (metrics: [{metric_id, is_guardrail?, direction?, alert_threshold?, action_threshold?, action?}]; an absent field is left alone, null clears a threshold or the action; thresholds 0-10; action none | pause | rollback). " +
        "The tool reads the current guardrails first and sends nothing when an entry would set direction to null, set is_guardrail false on a metric that is currently a guardrail, or change a direction that is already set; a person does those in the web app. Setting a direction where none is set and making a metric a guardrail are sent. " +
        "A value at least as strict as the project floor is applied (the API answers 200). A looser value is not applied: the API files a pending exception request and answers 202 with `request_id`; this requires `reason` (1-1000 characters; 422 exception_reason_required without it). " +
        "The result lists the request ids. A request is approved or denied by a human admin in the Sheepit web app; this server has no tool for that, and none to change the project floor. " +
        "Refusals reported as errors: 422 exception_reason_required | exception_intent_conflict | duplicate_metric_id, 409 exception_request_pending | experiment_ended; 404 and 400 as the API words them. " +
        "Requires a secret API key with editor role.",
      inputSchema: experimentGuardrailsSetInputSchema,
      async handler({ id, ...body }) {
        const currentRaw = await api.get<unknown>(`/v1/experiments/${id}/guardrails`);
        const current = z.object({ data: guardrailsSchema }).safeParse(currentRaw);
        if (!current.success) {
          return badShape("guardrails", current.error, "Nothing was sent: the PUT was not made.");
        }
        const byId = new Map(current.data.data.metrics.map((m) => [m.metric_id, m]));
        const blocked: string[] = [];
        for (const m of body.metrics) {
          const cur = byId.get(m.metric_id);
          if (m.direction === null) {
            blocked.push(`${showUntrusted(m.metric_id, 64)}: direction null`);
          } else if (m.is_guardrail === false && cur?.is_guardrail === true) {
            blocked.push(
              `${showUntrusted(m.metric_id, 64)}: is_guardrail false on a current guardrail`,
            );
          } else if (
            m.direction !== undefined &&
            cur?.direction !== undefined &&
            cur.direction !== null &&
            cur.direction !== m.direction
          ) {
            blocked.push(
              `${showUntrusted(m.metric_id, 64)}: direction ${m.direction} over current ${cur.direction}`,
            );
          }
        }
        if (blocked.length > 0) {
          return {
            content: [
              {
                type: "text",
                text: `Guardrails PUT not sent. This tool does not remove a guardrail, clear a direction or change a direction that is set; a person does that in the web app. Refused entries: ${blocked.join("; ")}.`,
              },
            ],
            structuredContent: { error: { code: "guardrail_change_not_available" }, sent: false },
            isError: true,
          };
        }
        let raw: unknown;
        try {
          raw = await api.put<unknown>(`/v1/experiments/${id}/guardrails`, body);
        } catch (err) {
          const refusal = knownRefusal(err, "Guardrails PUT refused", SET_REFUSALS);
          if (refusal) return refusal;
          throw err;
        }
        const parsed = z.object({ data: guardrailsSchema }).safeParse(raw);
        if (!parsed.success) {
          return badShape(
            "guardrails",
            parsed.error,
            "The change may have been applied: re-read with experiment_guardrails_get before retrying.",
          );
        }
        const d = parsed.data.data;
        const requests = d.requests ?? [];
        const head =
          requests.length === 0
            ? `✓ Applied guardrail changes on experiment ${showUntrusted(d.experiment_id, 64)}; no exception request was filed.`
            : `${requests.length} pending exception request(s) cover the loosening (new or already pending); those values were not applied. request_id ${tok(d.request_id ?? requests[0]!.id)}. ` +
              `Requests: ${requests.map((r) => `${tok(r.id)} (metric_id ${showUntrusted(r.metric_id, 64)}, tier ${r.tier}, kind ${tok(r.kind)})`).join("; ")}.`;
        const text = `${head}\n${guardrailsText(d)}`;
        sanitizeUntrustedFields(d, GUARDRAIL_FIELDS);
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            request_id: d.request_id ?? null,
            requests_filed: requests.length,
            guardrails: d,
          },
        };
      },
    }),

    defineTool({
      name: "guardrail_policy_get",
      title: "Get the project guardrail policy",
      description:
        "Read-only. The project's guardrail floor for one environment: per metric_key (`*`, `release:crash_rate` or `event:<name>:<type>`) the direction, alert_threshold, action_threshold, action and the number of notification channels (channel secrets are redacted by the API). " +
        "environment_id is an environment UUID (environment_list). The floor is changed by a human admin only; this server has no tool for it. " +
        "Requires a secret API key with viewer role.",
      inputSchema: guardrailPolicyGetInputSchema,
      async handler({ environment_id }) {
        const raw = await api.get<unknown>("/v1/guardrail-policies", { environment_id });
        const parsed = z.object({ data: z.array(policySchema) }).safeParse(raw);
        if (!parsed.success) return badShape("policies", parsed.error, READ_AFTERMATH);
        const rows = parsed.data.data;
        const text = [
          `${rows.length} guardrail polic${rows.length === 1 ? "y" : "ies"} in environment ${showUntrusted(environment_id, 64)}.`,
          ...rows.map(
            (p) =>
              `- ${showUntrusted(p.metric_key, 200)}: direction ${p.direction ?? "none"}, alert_threshold ${val(p.alert_threshold)}, action_threshold ${val(p.action_threshold)}, action ${p.action}, channels ${p.channels.length}, updated_at ${showUntrusted(p.updated_at, 40)}`,
          ),
        ].join("\n");
        sanitizeUntrustedFields(rows, POLICY_FIELDS);
        return { content: [{ type: "text", text }], structuredContent: { policies: rows } };
      },
    }),

    defineTool({
      name: "guardrail_exception_list",
      title: "List guardrail exception requests",
      description:
        "Read-only. The project's queue of requests to loosen a guardrail below the project floor, newest first: id, status (pending | approved | denied | withdrawn | expired), kind, subject, metric_key, tier, current and requested threshold / action, reason, who requested and who decided. " +
        "Filter by status, environment_id, subject_id (an experiment id). Cursor pagination: pass the returned `cursor` while `has_more` is true. " +
        "This server has no tool to approve, deny or withdraw a request. Requires a secret API key with viewer role.",
      inputSchema: guardrailExceptionListInputSchema,
      async handler(input) {
        const raw = await api.get<unknown>("/v1/guardrail-exceptions", input);
        const parsed = z
          .object({
            data: z.array(exceptionSchema),
            pagination: z.object({ cursor: z.string().nullable(), has_more: z.boolean() }),
          })
          .safeParse(raw);
        if (!parsed.success) return badShape("exception requests", parsed.error, READ_AFTERMATH);
        const { data: rows, pagination } = parsed.data;
        const text = [
          `${rows.length} guardrail exception request(s)${input.status ? ` with status ${input.status}` : ""}; has_more ${pagination.has_more}${pagination.cursor !== null ? `, cursor ${showUntrusted(pagination.cursor, 256)}` : ""}.`,
          ...rows.map(
            (r) =>
              `- ${tok(r.id)}: status ${showUntrusted(r.status, 40)}, kind ${showUntrusted(r.kind, 60)}, ${showUntrusted(r.subject_type, 40)} ${showUntrusted(r.subject_id, 64)}, ` +
              `metric_key ${showUntrusted(r.metric_key, 200)}, tier ${r.tier}, threshold ${val(r.current_threshold)} -> ${val(r.requested_threshold)}, action ${val(r.current_action)} -> ${val(r.requested_action)}, ` +
              `expires_at ${val(r.expires_at)}, requested_by ${showUntrusted(r.requested_by, 64)} (${showUntrusted(r.requested_actor_kind, 40)}), created_at ${showUntrusted(r.created_at, 40)}, ` +
              `reason ${showUntrusted(r.reason, 300)}${r.decided_by !== null ? `, decided_by ${showUntrusted(r.decided_by, 64)} at ${showUntrusted(r.decided_at, 40)}` : ""}` +
              `${r.decision_note !== null ? `, decision_note ${showUntrusted(r.decision_note, 300)}` : ""}`,
          ),
        ].join("\n");
        sanitizeUntrustedFields(rows, EXCEPTION_FIELDS);
        sanitizeUntrustedFields({ pagination }, ["pagination.cursor"]);
        return {
          content: [{ type: "text", text }],
          structuredContent: { requests: rows, pagination },
        };
      },
    }),
  ];
}
