/**
 * Experiment tools for the MCP server — agent-native A/B test setup.
 *
 * These tools let a customer's AI agent create + edit experiments
 * end-to-end. Each wraps ONE existing `/v1/experiments` route — no business
 * logic is forked here; the API owns the cross-field invariants (exactly one
 * control variant, variant weights summing to 100, ≥1 primary metric,
 * environment-belongs-to-project) and re-checks them server-side:
 *
 *   experiment_list   → GET   /v1/experiments       (secret key + viewer role)
 *   experiment_get    → GET   /v1/experiments/:id    (secret key + viewer)
 *   experiment_results → GET  /v1/experiments/:id/results (experiment-results.ts)
 *   experiment_flag_* → /v1/experiments/:id/flags     (experiment-flags.ts: list/bind/update/unbind)
 *   experiment_create → POST  /v1/experiments        (secret key + editor role)
 *   experiment_update → PATCH /v1/experiments/:id     (secret key + editor; draft-only)
 *                       POST  /v1/experiments/:id/traffic (a lone traffic_pct on a running/paused experiment; increase-only)
 *   experiment_power / start / pause / resume → experiment-lifecycle.ts
 *   experiment_end_preview / experiment_end → experiment-end.ts
 *   experiment_guardrails_get / set, guardrail_policy_get, guardrail_exception_list → experiment-guardrails.ts
 *
 * Auth/scope: the `/v1/experiments` plugin registers `requireSecretKey` for
 * the whole surface — every experiment tool needs a secret (`lp_sec_*`) key
 * (a publishable or dev key gets 401/403). Writes additionally need editor role.
 *
 * Anti-hallucination: customer-controlled strings (key / name / description /
 * hypothesis / variant keys+names / metric event names) round-trip through the
 * LLM channel, so they're wrapped in the text channel and stripped of
 * dangerous code points in structuredContent. Mirrors the campaign / flag tool
 * pattern — see src/lib/untrust.ts.
 */

import { z } from "zod";
import {
  createExperimentSchema,
  updateExperimentSchema,
  experimentListQuerySchema,
} from "../vendor/index.js";
import type { ApiClient } from "../lib/api-client.js";
import {
  type EnvironmentResolver,
  describeScope,
  environmentSlugField,
  scopeStructured,
} from "../lib/environments.js";
import {
  sanitizeUntrustedFields,
  showUntrusted,
  INVALID_NUMBER_MARKER,
  INVALID_LIST_MARKER,
} from "../lib/untrust.js";
import { type Tool, defineTool } from "./define.js";
import { EXPERIMENT_TARGETING_FIELDS } from "../vendor/experiment-schemas.js";
import { buildExperimentResultsTool } from "./experiment-results.js";
import { buildExperimentFlagTools } from "./experiment-flags.js";
import { buildExperimentLifecycleTools, planRefusal } from "./experiment-lifecycle.js";
import { buildExperimentEndTools } from "./experiment-end.js";
import { buildExperimentGuardrailTools } from "./experiment-guardrails.js";

const TARGETING_FIELD_LIST = EXPERIMENT_TARGETING_FIELDS.join(", ");
const BUCKETING_UNITS = "`user` = per-user bucketing, `device` = per-device bucketing";
const BUCKETING_NOTE = `bucketing_unit: ${BUCKETING_UNITS} (default \`user\`; only changeable while the experiment is a draft). `;
const BUCKETING_UPDATE_NOTE = `bucketing_unit: ${BUCKETING_UNITS} (omit to keep the current unit; only changeable while the experiment is a draft). `;
const PLAN_NOTE =
  "Plan fields (all optional): analysis_method sequential (always-valid, readable at any look) | fixed_horizon (valid only at target_end_date); " +
  "target_end_date (ISO-8601 with offset), target_n_per_arm (integer >= 1), min_runtime_days (0-365), target_mde_relative (> 0, max 100), target_power (between 0 and 1, exclusive). " +
  "A fixed_horizon experiment needs target_end_date and target_n_per_arm before it can start (422 fixed_horizon_requires_plan). " +
  "A percentile primary metric (p50/p75/p95/p99) with analysis_method sequential is refused with 422 percentile_primary_requires_fixed_horizon. ";
const TARGETING_CAVEATS =
  "Caveats: the subject's value comes from what the SDK reports, so this is audience selection, not access control. " +
  "An unknown or missing value never matches. Targeting on app_version / os_version currently matches NO device because no SDK reports them: use platform / country; " +
  "country is only sent by the Swift SDK, derived from the device locale region (not live geo). A device-less caller (/v1/config/resolve, server POST /v1/config) reports an experiment targeted on platform / country / app_version / os_version as pending instead of bucketing, and buckets one targeted only on attributes.<key>; a bucketing_unit=device experiment stays pending for a device-less caller. " +
  "`attributes.<key>` matches the subject's attributes: for a device, values synced with `PUT /v1/user-attributes/:key` (these win, and a key the sync owns hides a device-sent value for it) or sent by the SDK `identify()`; /v1/config/resolve uses the attributes in its request body; POST /v1/config uses synced values only. It only applies to identified subjects. Enrolment keeps a subject eligible once enrolled; the served arm is still bucketed on the current identity. " +
  "Requires a Sheepit API that supports targeting: the response echoes targeting_conditions, so check it matches what you sent.";

// Customer-controlled fields that round-trip via structuredContent.
// `variants.*.payload.*` is arbitrary customer JSON (z.record(z.unknown())
// on create) surfaced back on every read — same tool-poisoning vector the
// campaign tool strips on `creative.*.payload.*`.
const EXPERIMENT_FIELDS = [
  "id",
  "bucketing_unit",
  "analysis_method",
  "status",
  "key",
  "name",
  "description",
  "hypothesis",
  "variants.*.key",
  "variants.*.name",
  "variants.*.payload.*",
  "metrics.*.event_name",
  "metrics.*.aggregation_field",
  "targeting_conditions.*.field",
  "targeting_conditions.*.values",
];
// List/get return the same row shape; the list variant prefixes `*.`.
const EXPERIMENT_LIST_FIELDS = EXPERIMENT_FIELDS.map((f) => `*.${f}`);

/**
 * `traffic_pct` alone on a running/paused experiment goes to the increase-only ramp endpoint; anything
 * else (draft, other fields) stays a PATCH, whose 409 EXPERIMENT_NOT_DRAFT explains itself.
 */
async function patchOrRampTraffic(
  api: ApiClient,
  id: string,
  body: Record<string, unknown> & { traffic_pct?: number },
): Promise<ExperimentEnvelope> {
  const onlyTraffic = body.traffic_pct !== undefined && Object.keys(body).length === 1;
  if (onlyTraffic) {
    const current = await api.get<ExperimentEnvelope>(`/v1/experiments/${id}`);
    if (current.data.status === "running" || current.data.status === "paused") {
      return api.post<ExperimentEnvelope>(`/v1/experiments/${id}/traffic`, {
        traffic_pct: body.traffic_pct,
      });
    }
  }
  return api.patch<ExperimentEnvelope>(`/v1/experiments/${id}`, body);
}

/**
 * An API without targeting support accepts the field and drops it (200/201, nothing stored).
 * Compare what came back with what was sent so that is never reported as success.
 */
function targetingEchoNote(sent: unknown, returned: { targeting_conditions?: unknown }): string {
  if (sent === undefined) return "";
  return JSON.stringify(returned.targeting_conditions ?? null) === JSON.stringify(sent)
    ? ""
    : " ⚠ targeting_conditions in the response does not match what was sent: this Sheepit API may not support targeting yet, so it was NOT applied.";
}

/**
 * An API older than bucketing_unit support strips the field (the schema is not strict) and still
 * answers 201/200. The unit is fixed once the experiment leaves draft, so say so instead of "✓".
 * On create only (`omitEchoMeansUser`), an omitted echo for a `user` request is read as applied: the column arrived
 * 2026-09-17 with default `user`, so a create that omits it stored `user`. On update an omitted echo always warns,
 * because a downgraded API that dropped the field is exactly what omits it (the write and the echo landed 2026-11-09).
 * `device` must always come back as `device`.
 */
function bucketingEchoNote(
  sent: unknown,
  returned: { bucketing_unit?: unknown },
  omitEchoMeansUser: boolean,
): string {
  if (sent === undefined || returned.bucketing_unit === sent) return "";
  if (omitEchoMeansUser && sent === "user" && returned.bucketing_unit === undefined) return "";
  // An echoed value proves the API supports the field, so only a missing echo says "may not support".
  if (returned.bucketing_unit === undefined) {
    return " ⚠ bucketing_unit is missing from the response: this Sheepit API may not support bucketing_unit yet, so it was NOT applied. The unit is fixed once the experiment leaves draft.";
  }
  return ` ⚠ the response says bucketing_unit is ${showUntrusted(returned.bucketing_unit, 40)}, not what was sent; it was NOT applied as sent. The unit is fixed once the experiment leaves draft.`;
}

/** The variant count the text prints, only when `variants` really is an array. */
const variantCount = (v: unknown): string =>
  Array.isArray(v) ? String(v.length) : INVALID_LIST_MARKER;

/** A number the text interpolates; anything else (a string, null, NaN) renders as the invalid marker. */
const showNumber = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : INVALID_NUMBER_MARKER;

interface ExperimentEnvelope {
  data: {
    id: string;
    key: string;
    name: string;
    description: string | null;
    hypothesis: string | null;
    status: string;
    environment_id: string;
    traffic_pct: number;
    targeting_conditions?: unknown;
    bucketing_unit?: unknown;
    variants?: Array<{ key: string; name: string; is_control: boolean; weight: number }>;
    metrics?: Array<{ event_name: string; metric_type: string; is_primary: boolean }>;
    created_at: string;
    updated_at: string;
    [k: string]: unknown;
  };
}

interface ExperimentListEnvelope {
  data: ExperimentEnvelope["data"][];
  pagination: { cursor: string | null; has_more: boolean };
}

const idParam = z.object({ id: z.string().uuid().describe("Experiment UUID.") });

interface ExperimentsToolDeps {
  api: ApiClient;
  environments: EnvironmentResolver;
}

/** An experiment is bound to one environment: name it by slug or by id (one is required). */
const createExperimentInputSchema = createExperimentSchema.extend({
  environment_id: z
    .string()
    .uuid()
    .optional()
    .describe("UUID of an environment in this project. Use this OR `environment`."),
  environment: environmentSlugField.optional(),
});

export function buildExperimentTools({ api, environments }: ExperimentsToolDeps): Tool[] {
  return [
    defineTool({
      name: "experiment_list",
      title: "List experiments",
      description:
        "List experiments in the current project, newest-first, with their variants + metrics. " +
        "Filter by status (draft|running|paused|completed|archived) or free-text search across name/key. " +
        "Supports cursor pagination. Use experiment_get for one experiment's full detail, " +
        "experiment_create to set up a new A/B test.",
      inputSchema: experimentListQuerySchema,
      async handler(input) {
        const query: Record<string, string | number | boolean | undefined> = { limit: input.limit };
        if (input.status) query.status = input.status;
        if (input.search) query.search = input.search;
        if (input.cursor) query.cursor = input.cursor;

        const res = await api.get<ExperimentListEnvelope>("/v1/experiments", query);

        const lines =
          res.data.length === 0
            ? "No experiments matched."
            : res.data
                .map(
                  (e) =>
                    ` • ${showUntrusted(e.name)} (${showUntrusted(e.key)}) — ${showUntrusted(e.status, 40)} — ${showNumber(e.traffic_pct)}% traffic — id ${showUntrusted(e.id, 64)}`,
                )
                .join("\n");
        const more = res.pagination.has_more ? " (more available — pass `cursor` to paginate)" : "";

        sanitizeUntrustedFields(res.data, EXPERIMENT_LIST_FIELDS);

        return {
          content: [
            {
              type: "text",
              text: `${res.data.length} experiment${res.data.length === 1 ? "" : "s"}${more}:\n${lines}`,
            },
          ],
          structuredContent: { experiments: res.data, pagination: res.pagination },
        };
      },
    }),

    defineTool({
      name: "experiment_get",
      title: "Read an experiment",
      description:
        "Fetch a single experiment by id with its full variants (key/name/weight/control) and metrics (event/type/primary).",
      inputSchema: idParam,
      async handler({ id }) {
        const res = await api.get<ExperimentEnvelope>(`/v1/experiments/${id}`);
        const nameText = showUntrusted(res.data.name);
        const keyText = showUntrusted(res.data.key);
        sanitizeUntrustedFields(res.data, EXPERIMENT_FIELDS);
        return {
          content: [
            {
              type: "text",
              text: `Experiment ${nameText} (${keyText}) — ${showUntrusted(res.data.status, 40)}, ${showNumber(res.data.traffic_pct)}% traffic, ${variantCount(res.data.variants)} variants.`,
            },
          ],
          structuredContent: { experiment: res.data },
        };
      },
    }),

    defineTool({
      name: "experiment_create",
      title: "Create an experiment (draft)",
      description:
        "Create a new experiment in `draft` status — it does NOT collect data until started (experiment_start, or the dashboard). " +
        "key is immutable lowercase snake_case (2–128 chars). name the environment with `environment` (a slug such as 'stg', from `environment_list`) or `environment_id` (a UUID in this project); one is required unless a global default was saved with `environment_use`. " +
        "variants: 2–10 entries; EXACTLY ONE must have is_control=true, and the integer weights MUST sum to 100. " +
        "metrics: 1–20 entries; AT LEAST ONE must have is_primary=true. metric_type is conversion|count|sum|average|p50|p75|p95|p99|share_above. " +
        "conversion and count do not read a property (an aggregation_field sent with them is ignored). " +
        "sum, average, p50/p75/p95/p99 and share_above REQUIRE aggregation_field (omitting it is refused before the request is sent): the event property key, a bare key such as `duration_ms` " +
        "(starts with a letter or underscore, then letters, digits, `_` or `.`, max 64 characters; no `event_properties.` or `event_context.` prefix, `->>` or spaces; matched literally). " +
        "average = the per-event mean (sum of the field over all events with a readable value, divided by the number of those events), tested with the delta method. " +
        "p50/p75/p95/p99 = that percentile across members of each member's per-window SUM of the field. " +
        "share_above = the share of members in each arm whose per-window SUM of the field is strictly greater than threshold, tested as a two-proportion z-test. " +
        "share_above REQUIRES threshold (a number) as well as aggregation_field; a numeric threshold is refused on any other metric_type before the request is sent. " +
        "Whether a percentile metric gets a significance test is shown by its `inference` value per metric in experiment_results. " +
        "traffic_pct (1–100, default 10) is the fraction of users enrolled. " +
        PLAN_NOTE +
        "An omitted analysis_method is written sequential, so a percentile primary needs analysis_method fixed_horizon. " +
        BUCKETING_NOTE +
        `targeting_conditions (optional, ANDed, max 20; omit = everyone) limits WHO is eligible, each {field, op, values}: field is one of ${TARGETING_FIELD_LIST}, or attributes.<key> (nothing else is accepted; user_group is not supported). ` +
        TARGETING_CAVEATS +
        " " +
        "These invariants are enforced server-side — a violation returns 400 (INVALID_VARIANTS / INVALID_WEIGHTS / MISSING_PRIMARY_METRIC / INVALID_ENVIRONMENT). " +
        "Returns 409 EXPERIMENT_KEY_EXISTS if the key is taken. Requires a secret API key with editor role.",
      inputSchema: createExperimentInputSchema,
      async handler(input) {
        const { environment, environment_id, ...rest } = input;
        const selection = await environments.select({ environment, environment_id }, "required");
        if (!selection.ok) return selection.result;
        const { scope } = selection;
        let res: ExperimentEnvelope;
        try {
          res = await api.post<ExperimentEnvelope>("/v1/experiments", {
            ...rest,
            environment_id: scope.kind === "one" ? scope.send : undefined,
          });
        } catch (err) {
          const refusal = planRefusal(err, "Not created");
          if (refusal) return refusal;
          throw err;
        }
        const nameText = showUntrusted(res.data.name);
        const keyText = showUntrusted(res.data.key);
        const targetingNote = targetingEchoNote(rest.targeting_conditions, res.data);
        const bucketingNote = bucketingEchoNote(rest.bucketing_unit, res.data, true);
        sanitizeUntrustedFields(res.data, EXPERIMENT_FIELDS);
        return {
          content: [
            {
              type: "text",
              text: `✓ Created draft experiment ${nameText} (${keyText}) with ${variantCount(res.data.variants)} variants in ${describeScope(scope)}${res.data.analysis_method === undefined ? "" : `, analysis_method ${showUntrusted(res.data.analysis_method, 40)}`}. It collects no data until started (experiment_start). id ${showUntrusted(res.data.id, 64)}${targetingNote}${bucketingNote}`,
            },
          ],
          structuredContent: {
            environment: scopeStructured(scope),
            experiment: res.data,
            ...(targetingNote ? { targeting_applied: false } : {}),
            ...(bucketingNote ? { bucketing_unit_applied: false } : {}),
          },
        };
      },
    }),

    defineTool({
      name: "experiment_update",
      title: "Update an experiment (draft only; raise traffic alone on a running or paused one)",
      description:
        "Patch a draft experiment's name, description, hypothesis, traffic_pct, bucketing_unit, plan fields, or targeting_conditions " +
        `(replaces the whole list; [] = everyone; fields ${EXPERIMENT_TARGETING_FIELDS.join("|")} or attributes.<key> only). ${TARGETING_CAVEATS} ` +
        "Omit a field to PRESERVE its current value. " +
        BUCKETING_UPDATE_NOTE +
        PLAN_NOTE +
        "After start, analysis_method cannot change from sequential to fixed_horizon (409 analysis_method_locked). " +
        "ALLOWED only while status is `draft` — a running/paused/completed/archived experiment returns 409 EXPERIMENT_NOT_DRAFT " +
        "(its variants + metrics are frozen once it has collected data). " +
        "key, environment_id, variants, and metrics are NOT editable here. " +
        "EXCEPTION: on a running or paused experiment, send traffic_pct ALONE to ramp traffic UP (e.g. 1 -> 5 -> 20 -> 50 -> 100): " +
        "it is routed to POST /v1/experiments/:id/traffic. Increase-only (lower returns 409 TRAFFIC_NOT_INCREASE), so nobody already in " +
        "the experiment changes variant; refused with 409 EXCLUSION_GROUP_CONFLICT if another running/paused experiment sharing a flag " +
        "claims after this one; repeating the same value is a no-op (it re-runs the cache refresh). " +
        "Reachable errors: 409 EXPERIMENT_NOT_RAMPABLE (not running/paused), 409 TRAFFIC_NOT_INCREASE (lower value), " +
        "409 EXCLUSION_GROUP_CONFLICT, 409 INVALID_STATUS (changed concurrently; retry), 402 PREVIEW_LIMIT_EXCEEDED (daily write cap), " +
        "500 FANOUT_FAILED (traffic changed but caches were not refreshed; retry the same request). " +
        "Propagation: new subjects enter within ~5 min of server cache plus the SDK's config refresh interval (sdk-js 30s, SheepitKit 300s default). " +
        "Requires a secret API key with editor role.",
      inputSchema: updateExperimentSchema.extend({
        id: z.string().uuid().describe("Experiment UUID to update."),
      }),
      async handler(input) {
        const { id, ...body } = input;
        let res: ExperimentEnvelope;
        try {
          res = await patchOrRampTraffic(api, id, body);
        } catch (err) {
          const refusal = planRefusal(err, "Not updated");
          if (refusal) return refusal;
          throw err;
        }
        const nameText = showUntrusted(res.data.name);
        const keyText = showUntrusted(res.data.key);
        const targetingNote = targetingEchoNote(body.targeting_conditions, res.data);
        const bucketingNote = bucketingEchoNote(body.bucketing_unit, res.data, false);
        sanitizeUntrustedFields(res.data, EXPERIMENT_FIELDS);
        return {
          content: [
            {
              type: "text",
              text: `✓ Updated experiment ${nameText} (${keyText}) — ${showNumber(res.data.traffic_pct)}% traffic.${targetingNote}${bucketingNote}`,
            },
          ],
          structuredContent: {
            experiment: res.data,
            ...(targetingNote ? { targeting_applied: false } : {}),
            ...(bucketingNote ? { bucketing_unit_applied: false } : {}),
          },
        };
      },
    }),

    buildExperimentResultsTool(api),
    ...buildExperimentLifecycleTools(api),
    ...buildExperimentEndTools(api),
    ...buildExperimentGuardrailTools(api),
    ...buildExperimentFlagTools(api),
  ];
}
