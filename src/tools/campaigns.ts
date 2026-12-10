/**
 * Campaign tools for the MCP server. Each tool wraps one HTTP endpoint
 * with a tight, LLM-friendly Zod input schema + a structured-content
 * response that summarises what happened in plain English.
 *
 * Sheepit never sends: a campaign here is a registry entry (key + goal +
 * success metric) that tags the customer's own sends so Sheepit can measure
 * them. Launch / pause / destination tools were removed (slice S0).
 *
 * Description prose on every tool repeats the trinary update semantics
 * (omit = preserve, null = clear, value = set) because LLMs treat tool
 * schemas as the canonical contract.
 */

import { z } from "zod";
import {
  archiveCampaignSchema,
  campaignListQuerySchema,
  createCampaignSchema,
  updateCampaignSchema,
} from "../vendor/index.js";
import type { ApiClient } from "../lib/api-client.js";
import {
  type EnvironmentResolver,
  describeScope,
  environmentSlugField,
  scopeStructured,
} from "../lib/environments.js";
import { wrapUntrusted, sanitizeUntrustedFields } from "../lib/untrust.js";

// Fields customers populate on a Campaign that round-trip via the
// `structuredContent` channel. MCP-spec hosts MAY surface this channel
// direct-to-model, bypassing the `content[].text` sentinel wrap, so we
// strip dangerous code points on the way out.
//
// v2: `subject`/`from_name` are NOT top-level Campaign fields — they
// live inside `creative[].payload.*`.
// v3: audience RuleCondition values, success_metric event_name + filter
// values, and the full `creative.*.payload.*` map (32 keys ×
// 8000-char strings, customer-named). Both audience and metric.filter
// values are `string|number|bool` — the string-array idiom strips
// strings only.
const CAMPAIGN_FIELDS = [
  "name",
  "key",
  "description",
  "goal",
  "audience.*.field",
  "audience.*.values",
  "success_metric.event_name",
  "success_metric.filter.*.field",
  "success_metric.filter.*.values",
  "creative.*.name",
  "creative.*.payload.*",
];
// List response (campaign_list) doesn't carry creative/audience/metric —
// that endpoint returns a slim row shape. Keep the flat fields only.
const CAMPAIGN_LIST_FIELDS = ["*.name", "*.key", "*.description"];
import { type Tool, defineTool } from "./define.js";

interface CampaignsToolDeps {
  api: ApiClient;
  environments: EnvironmentResolver;
}

interface CampaignEnvelope {
  data: {
    id: string;
    key: string;
    name: string;
    status: string;
    [k: string]: unknown;
  };
}

interface ListEnvelope {
  data: Array<{ id: string; key: string; name: string; status: string }>;
  pagination: { cursor: string | null; has_more: boolean };
}

interface ResultsEnvelope {
  data: {
    campaign_id: string;
    status: string;
    results: unknown;
    results_updated_at: string | null;
  };
}

const idParam = z.object({ id: z.string().uuid().describe("Campaign UUID.") });

export function buildCampaignTools({ api, environments }: CampaignsToolDeps): Tool[] {
  return [
    defineTool({
      name: "campaign_list",
      title: "List campaigns",
      description:
        "List campaigns in the current project. Supports cursor pagination, status filter, free-text search across name/key/goal.",
      inputSchema: campaignListQuerySchema,
      async handler(input) {
        const res = await api.get<ListEnvelope>(
          "/v1/campaigns",
          input as Record<string, string | number | boolean | undefined>,
        );
        return {
          content: [
            {
              type: "text",
              text:
                res.data.length === 0
                  ? "No campaigns matched."
                  : `${res.data.length} campaign${res.data.length === 1 ? "" : "s"}${res.pagination.has_more ? " (more available — pass `cursor` to paginate)" : ""}:\n` +
                    res.data
                      .map(
                        (c) =>
                          ` • ${wrapUntrusted(c.name)} (${wrapUntrusted(c.key)}) — ${c.status} — id ${c.id}`,
                      )
                      .join("\n"),
            },
          ],
          structuredContent: {
            // Strip dangerous code points from customer-controlled fields
            // on every campaign before structuredContent exposes them to
            // the host LLM.
            campaigns: sanitizeUntrustedFields(res.data, CAMPAIGN_LIST_FIELDS),
            pagination: res.pagination,
          },
        };
      },
    }),

    defineTool({
      name: "campaign_get",
      title: "Read a campaign",
      description:
        "Fetch a single campaign by id with full audience / channels / creative / metric / budget / schedule / status.",
      inputSchema: idParam,
      async handler({ id }) {
        const res = await api.get<CampaignEnvelope>(`/v1/campaigns/${id}`);
        return {
          content: [
            {
              type: "text",
              text: `Campaign ${wrapUntrusted(res.data.name)} (${wrapUntrusted(res.data.key)}) is ${res.data.status}.`,
            },
          ],
          structuredContent: { campaign: sanitizeUntrustedFields(res.data, CAMPAIGN_FIELDS) },
        };
      },
    }),

    defineTool({
      name: "campaign_create",
      title: "Create a campaign (draft)",
      description:
        "Register a campaign (`key`, name, goal, success metric) in `draft` status so Sheepit can measure it. " +
        "Sheepit NEVER sends: the customer sends from their own email / ads / push tool, tagging links with `utm_campaign=<key>`. " +
        "Nothing is delivered by creating a campaign; there is no launch step. " +
        "`channels`, `creative` and `budget` are legacy fields kept until a schema cleanup: they are stored but never sent, so leave them out and never present a channel kind (email, meta, google, ...) to the user as a working delivery path. " +
        "Success metric: `{event_name, window_seconds?}` — defaults to a 7-day conversion window. " +
        "Pass `environment` (a slug from `environment_list`) or `environment_id` to tie it to one environment; omit both for every environment (the saved global default is not applied to this write).",
      inputSchema: createCampaignSchema.extend({ environment: environmentSlugField.optional() }),
      async handler(input) {
        const { environment, environment_id, ...rest } = input;
        const selection = await environments.select({ environment, environment_id }, "all", {
          sticky: false,
        });
        if (!selection.ok) return selection.result;
        const { scope } = selection;
        const res = await api.post<CampaignEnvelope>("/v1/campaigns", {
          ...rest,
          ...(scope.kind === "one" ? { environment_id: scope.send } : {}),
        });
        return {
          content: [
            {
              type: "text",
              text: `Created draft campaign ${wrapUntrusted(res.data.name)} (${wrapUntrusted(res.data.key)}) for ${describeScope(scope)}. Tag your own sends with utm_campaign=<key>, then read results with insights_query or campaign_results.`,
            },
          ],
          structuredContent: {
            environment: scopeStructured(scope),
            campaign: sanitizeUntrustedFields(res.data, CAMPAIGN_FIELDS),
          },
        };
      },
    }),

    defineTool({
      name: "campaign_update",
      title: "Update a campaign",
      description:
        "Patch a campaign. Allowed in any status except `archived`. " +
        "Trinary semantics for nullable fields: omit a field to PRESERVE its current value, send null to CLEAR, send a value to SET.",
      inputSchema: updateCampaignSchema.extend({ id: z.string().uuid() }),
      async handler(input) {
        const { id, ...body } = input;
        const res = await api.patch<CampaignEnvelope>(`/v1/campaigns/${id}`, body);
        return {
          content: [
            {
              type: "text",
              text: `Updated campaign ${wrapUntrusted(res.data.name)} (${wrapUntrusted(res.data.key)}).`,
            },
          ],
          structuredContent: { campaign: sanitizeUntrustedFields(res.data, CAMPAIGN_FIELDS) },
        };
      },
    }),

    defineTool({
      name: "campaign_archive",
      title: "Archive a campaign",
      description: "Archive a campaign. Removes it from the default list view but keeps history.",
      inputSchema: archiveCampaignSchema.extend({ id: z.string().uuid() }),
      async handler({ id }) {
        const res = await api.post<CampaignEnvelope>(`/v1/campaigns/${id}/archive`, {});
        return {
          content: [{ type: "text", text: `Archived ${wrapUntrusted(res.data.name)}.` }],
          structuredContent: { campaign: sanitizeUntrustedFields(res.data, CAMPAIGN_FIELDS) },
        };
      },
    }),

    defineTool({
      name: "campaign_results",
      title: "Read latest campaign results",
      description:
        "Fetch the latest results snapshot for a campaign. Observational per-campaign aggregate, not incrementality lift: lift needs a powered randomized holdout. Nothing recomputes this snapshot since the send stack was removed, so it is usually empty until the per-campaign readout ships; use insights_query for signups/conversions by utm_campaign.",
      inputSchema: idParam,
      async handler({ id }) {
        const res = await api.get<ResultsEnvelope>(`/v1/campaigns/${id}/results`);
        return {
          content: [
            {
              type: "text",
              text: `Status: ${res.data.status}. Results last updated ${res.data.results_updated_at ?? "never"}.`,
            },
          ],
          structuredContent: res.data,
        };
      },
    }),
  ];
}
