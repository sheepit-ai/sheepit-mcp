/**
 * Dashboard / Widget / Insights tools for the MCP server (Layer 4a).
 *
 * Closes the analytics loop in conversation: an LLM can list dashboards,
 * read existing ones, create new ones from a template OR from scratch,
 * add / update / remove widgets, and run arbitrary timeseries queries.
 *
 * The killer tool is `insights_query` — once an LLM can run any timeseries
 * against `events_raw`, it can answer "did signup rate drop after the last
 * deploy?" / "which UTM source converts best?" / "what's our crash-free
 * rate this morning?" without you ever opening a dashboard.
 *
 * Pairs with the campaign registry (Sheepit never sends):
 *   1. campaign_create  → register the key the customer tags sends with
 *   2. insights_query   → "what did utm_campaign=<key> drive?" (observational)
 *   3. dashboard_create → snapshot the answer for later
 */

import { z } from "zod";
import {
  createDashboardSchema,
  updateDashboardSchema,
  dashboardListQuerySchema,
  createWidgetSchema,
  updateWidgetSchema,
  insightsQueryRequestSchema,
  templateIdSchema,
  dashboardMaterializeSchema,
  DASHBOARD_TEMPLATE_BLUEPRINTS,
  findTemplateBlueprint,
} from "../vendor/index.js";
import { compareCombinationError, numericPropertyCombinationError } from "../vendor/index.js";
import type { InsightsQuery, InsightsQueryResult, TimeseriesQuery } from "../vendor/index.js";
import type { ApiClient } from "../lib/api-client.js";
import {
  type EnvironmentResolver,
  describeScope,
  environmentSlugField,
  scopeStructured,
} from "../lib/environments.js";
import { wrapUntrusted, sanitizeUntrustedFields } from "../lib/untrust.js";
import { type Tool, defineTool } from "./define.js";
import {
  RATIO_NOT_A_WIDGET,
  RATIO_QUERY_HELP,
  isEmptyRatioResult,
  ratioEmptyLead,
  summarizeRatioResult,
} from "./insights-ratio-summary.js";
import {
  COMPARE_NOT_A_WIDGET,
  COMPARE_QUERY_HELP,
  compareEmptyLead,
  isEmptyCompareResult,
  summarizeCompareResult,
} from "./insights-compare-summary.js";
import {
  NUMERIC_NOT_A_WIDGET,
  NUMERIC_PROPERTY_QUERY_HELP,
  experimentVariantSentence,
  isEmptyNumericResult,
  numericEmptyLead,
  summarizeNumericResult,
} from "./insights-numeric-summary.js";

// Customer-controlled fields on Dashboards / Widgets that round-trip
// via the structuredContent channel.
const DASHBOARD_FIELDS = ["name", "description"];
const DASHBOARD_LIST_FIELDS = DASHBOARD_FIELDS.map((f) => `*.${f}`);
const WIDGET_FIELDS = ["name", "description"];

interface DashboardsToolDeps {
  api: ApiClient;
  environments: EnvironmentResolver;
}

/** `insights_query` input: the API body plus an `environment` slug, resolved before sending. */
const insightsToolInputSchema = insightsQueryRequestSchema.extend({
  environment: environmentSlugField.optional(),
});

function assertNeverKind(d: never): never {
  throw new Error(`unhandled insights result kind: ${String((d as { kind?: unknown }).kind)}`);
}

/** No data at all, so the reader must be told where it looked (0.6-B). */
function isEmptyInsightsResult(d: InsightsQueryEnvelopeData): boolean {
  if (d.kind === "funnel") return (d.steps[0]?.count ?? 0) === 0;
  if (d.kind === "retention") return d.cohorts.every((c) => c.size === 0);
  if (d.kind === "numeric_property") return isEmptyNumericResult(d);
  if (d.kind === "ratio") return isEmptyRatioResult(d);
  if (d.kind === "compare") return isEmptyCompareResult(d);
  if (d.kind !== "timeseries") return assertNeverKind(d);
  return d.series.every((s) => s.points.every((p) => p.value === 0));
}

interface DashboardEnvelope {
  data: {
    id: string;
    name: string;
    description: string | null;
    [k: string]: unknown;
  };
}

interface ListDashboardsEnvelope {
  data: Array<{ id: string; name: string; description: string | null; created_at: string }>;
}

interface WidgetEnvelope {
  data: {
    id: string;
    dashboard_id: string;
    type: string;
    name: string;
    [k: string]: unknown;
  };
}

/** Derived from the vendored result union, so a new `query.kind` fails the build in the exhaustive checks below. */
type InsightsQueryEnvelopeData = InsightsQueryResult;

interface InsightsQueryEnvelope {
  data: InsightsQueryEnvelopeData;
}

const dashboardIdParam = z.object({ id: z.string().uuid().describe("Dashboard UUID.") });
const widgetIdParam = z.object({
  dashboard_id: z.string().uuid().describe("Dashboard UUID."),
  widget_id: z.string().uuid().describe("Widget UUID."),
});

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * The `count_distinct` field this query asked for, or `undefined` when it
 * counted rows.
 *
 * 🔴 This is why `summarizeInsightsResult` needs the QUERY and not just the
 * result: `COUNT(DISTINCT …)` is computed per bucket, and per-bucket distinct
 * counts DO NOT ADD (an entity active on two days is counted on both). The
 * result carries no marker saying "these values are distinct counts", so
 * without the query the summary cannot tell a summable series from a
 * non-summable one — and summing a non-summable one is the exact defect PR
 * #1120 fixed on the web client. The only correct whole-window distinct count
 * is `interval: "total"` (+ `completeDaysOnly: true` for a complete-days MAU).
 *
 * The cast is a WIDENING one: `aggregation` carries a Zod `.default()`, so its
 * inferred type is non-optional, but a handler invoked with a hand-built
 * payload (every unit test here) skips that parse. Widening lets this read the
 * absent case instead of throwing on it.
 */
function distinctFieldOf(query: InsightsQuery): string | undefined {
  if (query.kind !== "timeseries") return undefined;
  const aggregation = query.aggregation as TimeseriesQuery["aggregation"] | undefined;
  return aggregation?.kind === "count_distinct" ? aggregation.field : undefined;
}

/** Compress an insights result into a one-line summary the LLM can read aloud. */
function summarizeInsightsResult(d: InsightsQueryEnvelopeData, query: InsightsQuery): string {
  if (d.kind === "funnel") {
    const stepLines = d.steps
      .map((s) => `${wrapUntrusted(s.event)}:${s.count}(${s.percentage}%)`)
      .join(" → ");
    return (
      `funnel: ${d.steps.length} steps, overall=${d.overallConversion}% ` +
      `(window=${d.conversionWindow}, ${d.fromIso} → ${d.toIso}). ${stepLines}`
    );
  }
  if (d.kind === "numeric_property") return summarizeNumericResult(d, query);
  if (d.kind === "ratio") return summarizeRatioResult(d);
  if (d.kind === "compare") return summarizeCompareResult(d);
  if (d.kind === "retention") {
    const cohortCount = d.cohorts.length;
    const maxPeriods = Math.max(...d.cohorts.map((c) => c.retention.length), 0);
    return (
      `retention: ${cohortCount} cohorts, up to ${maxPeriods} ${d.interval} periods ` +
      `(${d.fromIso} → ${d.toIso})`
    );
  }
  if (d.kind !== "timeseries") return assertNeverKind(d);
  // timeseries
  const totalPoints = d.series.reduce((acc, s) => acc + s.points.length, 0);
  const distinctField = distinctFieldOf(query);
  // `interval: "total"` means the server returned ONE bucket per series
  // spanning the whole window, so a series' single value IS the whole-window
  // figure — no addition happens and the number is honest even for a distinct
  // count. At any real grain, a per-series sum of distinct counts is not.
  const isWholeWindow = d.interval === "total";
  const seriesTotals = d.series.map((s) => ({
    name: s.name,
    total: s.points.reduce((sum, p) => sum + p.value, 0),
    peak: s.points.reduce((max, p) => (p.value > max ? p.value : max), 0),
  }));
  const summable = distinctField === undefined || isWholeWindow;
  const ranked = [...seriesTotals]
    .sort((a, b) => (summable ? b.total - a.total : b.peak - a.peak))
    .slice(0, 3);
  // Series names carry end-user UTM values through the analytics pipeline
  // (vector B in the MCP audit). Wrap them so the LLM never treats UTM
  // content as instructions.
  const topSeries = ranked
    .map((s) => `${wrapUntrusted(s.name)}=${summable ? s.total : s.peak}`)
    .join(", ");
  const topLabel = summable ? "top" : "top by PEAK bucket (not a total)";

  // The headline figure. 🔴 A summed distinct count is never printed, under
  // any label — that is the defect this PR exists to fix, and an MCP summary
  // is the surface an agent is most likely to quote verbatim.
  const headline =
    distinctField === undefined
      ? `total=${totalValue(seriesTotals)}`
      : isWholeWindow
        ? d.series.length === 1
          ? `whole-window distinct ${distinctField}=${seriesTotals[0]?.total ?? 0}`
          : `whole-window distinct ${distinctField} per series (distinct counts do NOT add across series either — never sum the per-series figures below)`
        : `NO total — these are per-bucket distinct ${distinctField} counts and COUNT(DISTINCT …) does not add across buckets`;
  // 🔴 `completeDaysOnly:true` is only a valid REQUEST when the window has at
  // least one complete local day: the server throws `no_complete_days` (400)
  // otherwise — `lib/analytics/local-calendar-window.ts`. For `"today"`, `1h`
  // and `24h`, `completeDays` IS 0, so recommending the flag unconditionally
  // told the LLM to send a request the API rejects. Recommend it only when the
  // server's own `completeDays` says it would be accepted.
  const hasCompleteDays = d.completeDays !== undefined && d.completeDays > 0;
  const completeDaysSuffix =
    d.completeDays === undefined
      ? " (add completeDaysOnly:true for a complete-local-days figure, i.e. the MAU/DAU form — valid only when the window has at least one complete local day)"
      : hasCompleteDays
        ? " (add completeDaysOnly:true for a complete-local-days figure, i.e. the MAU/DAU form)"
        : " (this window has 0 complete local days, so completeDaysOnly:true would be REJECTED — widen the range first)";
  const wholeWindowHint =
    distinctField !== undefined && !isWholeWindow
      ? `. For a whole-window distinct ${distinctField}, re-run the same query with interval:"total"${completeDaysSuffix}.`
      : "";

  // Two server-computed facts change how the numbers above must be READ, so
  // they belong in the line the LLM reads aloud, not only in structuredContent:
  //   - completeThroughIso — the window ends in a PARTIAL day; everything at
  //     or after it is "today so far", never a finished day's figure.
  //   - dataCoverageFromIso — the window starts before what this caller can be
  //     answered for (storage retention, project creation, or plan
  //     retention), so the leading 0-buckets are gap-fill, not idle days.
  const endsPartial = d.completeThroughIso !== undefined && d.completeThroughIso < d.toIso;
  const completeNote = endsPartial
    ? ` Complete through ${d.completeThroughIso}` +
      (d.completeDays !== undefined
        ? ` (${d.completeDays} complete local day${d.completeDays === 1 ? "" : "s"})`
        : "") +
      `; points at or after it are "today so far" — do not read them as a finished day.` +
      // A whole-window figure over a window that ends mid-day SWALLOWS the
      // partial day into the number itself, where no per-point caveat can
      // reach it. Say so, and name the flag that fixes it.
      // Same guard as `wholeWindowHint`: this branch used to print
      // "(0 complete local days)" and then recommend completeDaysOnly:true in
      // the very next clause — a request that 400s. Silence would be worse
      // than the wrong advice, so the 0-day case gets its own sentence: the
      // number IS the in-progress period, and there is no flag that fixes it.
      (isWholeWindow
        ? hasCompleteDays
          ? ` This whole-window figure spans ${d.fromIso} → ${d.toIso}, so it INCLUDES that in-progress day; send completeDaysOnly:true to end it at ${d.completeThroughIso} instead.`
          : ` This window has 0 complete local days, so the figure IS the in-progress period — completeDaysOnly:true would be REJECTED here; widen the range to compare finished days.`
        : "")
    : "";
  const coverageNote =
    d.dataCoverageFromIso !== undefined && d.dataCoverageFromIso > d.fromIso
      ? ` Window is TRUNCATED: nothing before ${d.dataCoverageFromIso} can be queried (storage retention, the project's creation, or your plan's retention window), so earlier buckets are gap-filled zeroes, not idle periods.`
      : "";
  return (
    `${d.series.length} series, ${totalPoints} points, ${headline} ` +
    `(interval=${d.interval}, ${d.fromIso} → ${d.toIso})` +
    (topSeries ? `. ${topLabel}: ${topSeries}` : "") +
    (d.excludedInvalidVersionCount !== undefined
      ? ` (${d.excludedInvalidVersionCount} row${d.excludedInvalidVersionCount === 1 ? "" : "s"} excluded — stored version was not comparable)`
      : d.excludedInvalidVersionCountStatus !== undefined
        ? ` (exclusion count unavailable — ${d.excludedInvalidVersionCountStatus})`
        : "") +
    wholeWindowHint +
    completeNote +
    coverageNote +
    experimentVariantSentence(d)
  );
}

/** Sum across series+buckets. Only ever called for `aggregation: count`, where
 *  rows genuinely add — see `distinctFieldOf`. */
function totalValue(seriesTotals: Array<{ total: number }>): number {
  return seriesTotals.reduce((acc, s) => acc + s.total, 0);
}

export function buildDashboardTools({ api, environments }: DashboardsToolDeps): Tool[] {
  return [
    // ── Dashboard CRUD ─────────────────────────────────────────────────

    defineTool({
      name: "dashboard_list",
      title: "List dashboards in the current project",
      description:
        "List every dashboard installed in the current project (excludes archived). Returns id / name / description / created_at per row. Use dashboard_get for the full widget list.",
      inputSchema: dashboardListQuerySchema,
      async handler() {
        const res = await api.get<ListDashboardsEnvelope>("/v1/dashboards");
        return {
          content: [
            {
              type: "text",
              text:
                res.data.length === 0
                  ? "No dashboards in this project yet. Create one with dashboard_create or dashboard_template_list to seed from a template."
                  : `${res.data.length} dashboard${res.data.length === 1 ? "" : "s"}:\n` +
                    res.data
                      .map(
                        (d) =>
                          ` • ${wrapUntrusted(d.name)} — ${wrapUntrusted(d.description ?? "(no description)")} — id ${d.id}`,
                      )
                      .join("\n"),
            },
          ],
          structuredContent: {
            dashboards: sanitizeUntrustedFields(res.data, DASHBOARD_LIST_FIELDS),
          },
        };
      },
    }),

    defineTool({
      name: "dashboard_get",
      title: "Read one dashboard with its widgets",
      description:
        "Fetch a single dashboard by id, including the full widget list (each with its query, viz, and position). Use this to understand what's on a dashboard before editing it.",
      inputSchema: dashboardIdParam,
      async handler({ id }) {
        const res = await api.get<DashboardEnvelope>(`/v1/dashboards/${id}`);
        const widgets =
          (res.data["widgets"] as Array<{ id: string; name: string; type: string }>) ?? [];
        return {
          content: [
            {
              type: "text",
              text:
                `Dashboard ${wrapUntrusted(res.data.name)} — ${wrapUntrusted(res.data.description ?? "(no description)")}\n` +
                `${widgets.length} widget${widgets.length === 1 ? "" : "s"}` +
                (widgets.length > 0
                  ? ":\n" +
                    widgets
                      .map((w) => ` • ${wrapUntrusted(w.name)} (${w.type}) — id ${w.id}`)
                      .join("\n")
                  : "."),
            },
          ],
          structuredContent: { dashboard: sanitizeUntrustedFields(res.data, DASHBOARD_FIELDS) },
        };
      },
    }),

    defineTool({
      name: "dashboard_create",
      title: "Create a new (empty) dashboard",
      description:
        "Create an empty dashboard with `name` and optional `description`. Returns the new id. " +
        "Use widget_create afterward to add individual widgets, or use dashboard_materialize to create a dashboard with all widgets in one atomic call. " +
        "To discover valid event names for queries, call event_catalog_canonical first.",
      inputSchema: createDashboardSchema,
      async handler(input) {
        const res = await api.post<DashboardEnvelope>("/v1/dashboards", input);
        return {
          content: [
            {
              type: "text",
              text: `Created dashboard ${wrapUntrusted(res.data.name)}. Id: ${res.data.id}.`,
            },
          ],
          structuredContent: { dashboard: sanitizeUntrustedFields(res.data, DASHBOARD_FIELDS) },
        };
      },
    }),

    defineTool({
      name: "dashboard_update",
      title: "Update an existing dashboard",
      description:
        "Update name / description / layout of an existing dashboard. Trinary semantics for nullable fields: omit = preserve, send `null` to clear, send a value to overwrite. Templates (is_template = true) can't be edited via this tool — they're read-only.",
      inputSchema: updateDashboardSchema.extend({ id: z.string().uuid() }),
      async handler(input) {
        const { id, ...body } = input;
        const res = await api.patch<DashboardEnvelope>(`/v1/dashboards/${id}`, body);
        return {
          content: [{ type: "text", text: `Updated dashboard ${wrapUntrusted(res.data.name)}.` }],
          structuredContent: { dashboard: sanitizeUntrustedFields(res.data, DASHBOARD_FIELDS) },
        };
      },
    }),

    defineTool({
      name: "dashboard_delete",
      title: "Soft-delete (archive) a dashboard",
      description:
        "Soft-delete a dashboard — it stops appearing in dashboard_list but its history is retained. Templates can't be deleted.",
      inputSchema: dashboardIdParam,
      async handler({ id }) {
        await api.delete(`/v1/dashboards/${id}`);
        return {
          content: [{ type: "text", text: `Archived dashboard ${id}.` }],
          structuredContent: { id, archived: true },
        };
      },
    }),

    // ── Templates ──────────────────────────────────────────────────────

    defineTool({
      name: "dashboard_template_list",
      title: "List built-in dashboard templates",
      description:
        "Read-only enumeration of every starter dashboard the platform ships with. Returns id / name / tagline / description / icon / widget_count per template. Use dashboard_template_get(id) to retrieve the full widget specs, then materialize via dashboard_create + widget_create calls.",
      inputSchema: z.object({}).strict(),
      async handler() {
        const summary = DASHBOARD_TEMPLATE_BLUEPRINTS.map((t) => ({
          id: t.id,
          name: t.name,
          tagline: t.tagline,
          description: t.description,
          icon: t.icon,
          widget_count: t.widgets.length,
        }));
        const lines = summary.map(
          (t) => ` ${t.icon} ${t.name} — ${t.tagline} (${t.widget_count} widgets) — id "${t.id}"`,
        );
        return {
          content: [
            {
              type: "text",
              text: `${summary.length} template${summary.length === 1 ? "" : "s"} available:\n${lines.join("\n")}`,
            },
          ],
          structuredContent: { templates: summary },
        };
      },
    }),

    defineTool({
      name: "dashboard_template_get",
      title: "Get the full widget specs for a template",
      description:
        "Returns the full blueprint for a template (id, version, name, description, icon, full widgets array with each slotId + query + viz + position). Use this to fetch the recipe, then call dashboard_materialize once with the widgets to create the dashboard atomically (recommended); alternatively call dashboard_create + a widget_create per item. `version` is the template's current version and each widget's `slotId` is its stable identifier within the template. dashboard_materialize accepts them as optional lineage (`source_template_id`, `source_template_version`, and `template_slot_id` per widget); dashboard_create and widget_create have no lineage fields. Returns 404 if the template id is unknown.",
      inputSchema: z.object({
        template_id: templateIdSchema.describe(
          "Template id from dashboard_template_list (e.g. 'friction').",
        ),
      }),
      async handler({ template_id }) {
        const blueprint = findTemplateBlueprint(template_id);
        if (!blueprint) {
          return {
            content: [
              {
                type: "text",
                text: `Unknown template: "${template_id}". Run dashboard_template_list to see what's available.`,
              },
            ],
            isError: true,
          };
        }
        return {
          content: [
            {
              type: "text",
              text:
                `Template "${blueprint.name}" (${blueprint.id}, version ${blueprint.version}) — ${blueprint.tagline}\n` +
                `${blueprint.widgets.length} widgets to materialize; each carries a slotId ` +
                `identifying it within the template.` +
                (blueprint.params === undefined
                  ? ""
                  : `\nParams (send as template_params; a param without a default is required): ` +
                    blueprint.params
                      .map(
                        (p) =>
                          `$${p.id} = ${p.label} [${p.kind}]` +
                          (p.default === undefined ? "" : ` default ${p.default}`),
                      )
                      .join("; ")),
            },
          ],
          structuredContent: { template: blueprint },
        };
      },
    }),

    // ── Widgets ────────────────────────────────────────────────────────

    defineTool({
      name: "widget_create",
      title: "Add a widget to a dashboard",
      description:
        "Create a new widget on the given dashboard. " +
        `\`type\` is a widget type: 'timeseries' | 'funnel' | 'retention'. ${NUMERIC_NOT_A_WIDGET} ${RATIO_NOT_A_WIDGET} ${COMPARE_NOT_A_WIDGET} ` +
        "`query` is an InsightsQuery — a discriminated union on `kind`:\n\n" +
        "**timeseries** — `{ kind: 'timeseries', event, interval: 'minute'|'hour'|'day'|'week'|'total', range, filters?, breakdownProperty?, breakdownLimit?, aggregation?, completeDaysOnly?, completePeriodsOnly? }`\n" +
        "  `interval: 'total'` is not a grain — it returns ONE bucket spanning the whole range, and it is the " +
        "only correct way to read a whole-window `count_distinct`, because `COUNT(DISTINCT …)` per bucket is not " +
        "summable (an entity active in two buckets would be counted twice). `completeDaysOnly: true` clamps the " +
        "window's END to the last COMPLETE local day, so a partial day never enters a total or a comparison; " +
        "`interval: 'total'` + `completeDaysOnly: true` over a `'30d'` range IS the MAU. A `breakdownProperty` of `timestamp` is refused (400); `'experiment_variant:<experimentKey>'` splits by each user's assigned variant (`sheepit_help { topic: \"insights\" }`).\n" +
        "**funnel** — `{ kind: 'funnel', steps: [eventA, eventB, ...], conversionWindow: '7d', range, filters? }` (2–10 ordered event names)\n" +
        "**retention** — `{ kind: 'retention', cohortEvent, returnEvent, interval: 'day'|'week', range, filters? }`\n\n" +
        "`range` is `{ kind: 'relative', last: 'today'|'yesterday'|'7d'|'30d'|'90d'|'1h' }` or `{ kind: 'absolute', fromIso, toIso }`. The day-grained presets are LOCAL-CALENDAR windows resolved in the project timezone, not `now − N×24h`. `'24h'` is also accepted but is LEGACY — it is a rolling 24-hour window, so it can never be a DAU (a DAU is a count over a COMPLETE local day); use `'yesterday'` or `'today'` instead. \n\n" +
        "`filters` is an array of `{field, op, value}`; field names are either a top-level column " +
        "(`app_version`, `os_version`, `sdk_version`, `platform`, `country`, `device_type`, ...) or a dot-path " +
        "under `event_properties`/`event_context`. Ordered filters (`gt`/`gte`/`lt`/`lte`) on `app_version`, " +
        "`os_version`, `sdk_version`, or one of the three allowlisted `event_context` version paths " +
        "(`app.version`, `sdk.version`, `device.os_version`) compare the operand as a VERSION, not a plain " +
        "number, and require a comparable operand (1-8 dot-separated numeric components); a prerelease suffix " +
        "or non-integer number is rejected before the request reaches the server. A `timeseries` result can " +
        "carry `excludedInvalidVersionCount` — rows excluded because their stored version value wasn't " +
        "comparable, present only when the query had at least one such ordered version filter.\n\n" +
        "`viz` controls presentation:\n" +
        "  timeseries: `{ kind: 'timeseries', chartType: 'line'|'bar'|'area'|'stacked_bar'|'single_metric' }`\n" +
        "  funnel:     `{ kind: 'funnel', showCounts: true|false }`\n" +
        "  retention:  `{ kind: 'retention', colorScale: 'heatmap'|'none' }`\n\n" +
        "`position` auto-places at {x:0,y:0,w:4,h:3} if omitted. Templates can't have widgets added via this tool.",
      inputSchema: createWidgetSchema.extend({
        dashboard_id: z.string().uuid().describe("Target dashboard."),
      }),
      async handler(input) {
        const { dashboard_id, ...body } = input;
        const res = await api.post<WidgetEnvelope>(`/v1/dashboards/${dashboard_id}/widgets`, body);
        return {
          content: [
            {
              type: "text",
              text: `Created widget ${wrapUntrusted(res.data.name)} (${res.data.type}). Id: ${res.data.id}.`,
            },
          ],
          structuredContent: { widget: sanitizeUntrustedFields(res.data, WIDGET_FIELDS) },
        };
      },
    }),

    defineTool({
      name: "widget_update",
      title: "Update an existing widget",
      description: `Update name / description / position / query / viz of a single widget. Trinary semantics for nullable fields. For bulk position changes (drag/drop save), prefer the dashboard layout endpoint at the API level — this tool is for one-widget edits. ${NUMERIC_NOT_A_WIDGET} ${RATIO_NOT_A_WIDGET} ${COMPARE_NOT_A_WIDGET}`,
      inputSchema: updateWidgetSchema.extend({
        dashboard_id: z.string().uuid(),
        widget_id: z.string().uuid(),
      }),
      async handler(input) {
        const { dashboard_id, widget_id, ...body } = input;
        const res = await api.patch<WidgetEnvelope>(
          `/v1/dashboards/${dashboard_id}/widgets/${widget_id}`,
          body,
        );
        return {
          content: [{ type: "text", text: `Updated widget ${wrapUntrusted(res.data.name)}.` }],
          structuredContent: { widget: sanitizeUntrustedFields(res.data, WIDGET_FIELDS) },
        };
      },
    }),

    defineTool({
      name: "widget_delete",
      title: "Remove a widget from a dashboard",
      description:
        "Hard-delete a widget. The dashboard remains; only this single widget is removed.",
      inputSchema: widgetIdParam,
      async handler({ dashboard_id, widget_id }) {
        await api.delete(`/v1/dashboards/${dashboard_id}/widgets/${widget_id}`);
        return {
          content: [{ type: "text", text: `Deleted widget ${widget_id}.` }],
          structuredContent: { dashboard_id, widget_id, deleted: true },
        };
      },
    }),

    // ── Materialize (atomic create-dashboard-with-widgets) ─────────────

    defineTool({
      name: "dashboard_materialize",
      title: "Create a fully-configured dashboard from a single call",
      description:
        "Create a dashboard and all its widgets in ONE atomic operation — if any widget fails validation, " +
        "the whole dashboard is rolled back (nothing persists). Use this for 'build me a dashboard that shows X' " +
        "requests instead of calling dashboard_create + N × widget_create in sequence.\n\n" +
        "**Workflow:**\n" +
        "1. Call event_catalog_canonical to discover valid event names for your project.\n" +
        "2. Compose your widget specs (each needs `type`, `name`, `query`, and optionally `viz` + `position`).\n" +
        "3. Call dashboard_materialize once with the dashboard name + the full widgets array.\n\n" +
        `**Widget \`query\` kinds:** ${NUMERIC_NOT_A_WIDGET} ${RATIO_NOT_A_WIDGET} ${COMPARE_NOT_A_WIDGET}\n\n` +
        "timeseries: `{ kind: 'timeseries', event, interval: 'minute'|'hour'|'day'|'week'|'total', range, filters?, breakdownProperty?, breakdownLimit?, aggregation?, completeDaysOnly?, completePeriodsOnly? }`\n" +
        "  `'total'` returns ONE bucket spanning the whole range — the only correct way to read a whole-window " +
        "`count_distinct`, since per-bucket distinct counts are not summable. `completeDaysOnly: true` ends the " +
        "window at the last COMPLETE local day (`'total'` + `completeDaysOnly` over `'30d'` IS the MAU). A `breakdownProperty` of `timestamp` is refused (400).\n" +
        "funnel:     `{ kind: 'funnel', steps: [eventA, eventB, ...], conversionWindow: '7d', range, filters? }` (2–10 events)\n" +
        "retention:  `{ kind: 'retention', cohortEvent, returnEvent, interval: 'day'|'week', range, filters? }`\n\n" +
        "**Widget `viz` shapes:**\n" +
        "timeseries: `{ kind: 'timeseries', chartType: 'line'|'bar'|'area'|'stacked_bar'|'single_metric' }`\n" +
        "funnel:     `{ kind: 'funnel', showCounts: true }`\n" +
        "retention:  `{ kind: 'retention', colorScale: 'heatmap'|'none' }`\n\n" +
        "`range` is `{ kind: 'relative', last: 'today'|'yesterday'|'7d'|'30d'|'90d'|'1h' }` or `{ kind: 'absolute', fromIso, toIso }`. The day-grained presets are LOCAL-CALENDAR windows resolved in the project timezone, not `now − N×24h`. `'24h'` is also accepted but is LEGACY — it is a rolling 24-hour window, so it can never be a DAU (a DAU is a count over a COMPLETE local day); use `'yesterday'` or `'today'` instead. " +
        "`position` auto-places if omitted. Max 24 widgets per call. " +
        "To discover valid event names, call event_catalog_canonical first.",
      inputSchema: dashboardMaterializeSchema,
      async handler(input) {
        const res = await api.post<{
          data: {
            id: string;
            name: string;
            description: string | null;
            widgets: Array<{ id: string; type: string; name: string }>;
          };
        }>("/v1/dashboards/materialize", input);
        const widgets = res.data.widgets ?? [];
        return {
          content: [
            {
              type: "text",
              text:
                `Materialized dashboard ${wrapUntrusted(res.data.name)} (id: ${res.data.id}) ` +
                `with ${widgets.length} widget${widgets.length === 1 ? "" : "s"}: ` +
                widgets.map((w) => `${wrapUntrusted(w.name)} (${w.type})`).join(", "),
            },
          ],
          structuredContent: {
            dashboard: sanitizeUntrustedFields(res.data, DASHBOARD_FIELDS),
          },
        };
      },
    }),

    // ── Insights query (the LLM power tool) ────────────────────────────

    defineTool({
      name: "insights_query",
      title:
        "Run an analytics query (timeseries, numeric_property, ratio, compare, funnel, or retention) against your events",
      description:
        "Execute a one-shot InsightsQuery without saving it as a widget. " +
        "It reads the API key's environment (Production for a `sheepit login` key) unless you pass " +
        "`environment` (a slug from `environment_list`; slugs differ per project) or `environment_id`; the result " +
        "starts by naming the environment and window it read, so an empty environment is never mistaken for no data. " +
        "Use this to answer questions like 'how many signups yesterday?' / 'errors-per-hour by app version this week?' / 'show me signup→enroll→complete funnel' / 'weekly retention since signup'. " +
        "Six `query.kind` values are supported (timeseries, numeric_property, ratio, compare, funnel, retention):\n\n" +
        "**timeseries** — count events over time.\n" +
        "  `{ kind: 'timeseries', event, interval, range, filters?, breakdownProperty?, breakdownLimit?, aggregation?, completeDaysOnly?, completePeriodsOnly? }`\n" +
        "  `interval` is 'minute'|'hour'|'day'|'week'|'total'. `'total'` is not a grain: it returns ONE bucket " +
        "spanning the whole resolved range, and it is the only correct way to read a whole-window " +
        "`count_distinct` — `COUNT(DISTINCT …)` per bucket is not summable, so adding up per-day unique counts " +
        "double-counts anyone active on two days.\n" +
        "  `completeDaysOnly: true` clamps the window's END to the last COMPLETE local DAY, so a partial day " +
        "never enters a total, a mean or a comparison. `{ interval: 'total', completeDaysOnly: true, " +
        "range: {kind:'relative', last:'30d'}, aggregation: {kind:'count_distinct', field:'subject'} }` IS the " +
        "MAU in one request; the same with `last: 'yesterday'` is the latest DAU. " +
        "It is REJECTED (400) when the window has no complete local day yet — `'today'`, `'1h'` and the legacy " +
        "`'24h'` always do, so never send it with those. " +
        "At `interval: 'week'` the clamp is still a DAY boundary, not a week boundary: the trailing WEEK bucket " +
        "is partial, and because the window now ends exactly at the complete-day boundary the response carries " +
        "no `incompleteFromIso` to flag it. So at week grain read the LAST bucket as a part-week, and prefer " +
        "`interval: 'total'` (or `'day'`) whenever the figure must not contain a partial period.\n" +
        "  `aggregation` is `{kind:'count'}` (default) or `{kind:'count_distinct',field:<field>}`. For UNIQUE\n" +
        "  USERS the field is the synthetic `'subject'` (= `COALESCE(user_id, anonymous_id)`): `'user_id'` alone\n" +
        "  misses anonymous traffic, `'anonymous_id'` alone over-counts every signed-in user whose SDK `reset()`\n" +
        "  minted a fresh anonymous id. A `breakdownProperty` of `timestamp` is refused (400).\n\n" +
        NUMERIC_PROPERTY_QUERY_HELP +
        RATIO_QUERY_HELP +
        COMPARE_QUERY_HELP +
        "**funnel** — step-to-step conversion within a conversion window.\n" +
        "  `{ kind: 'funnel', steps: [eventA, eventB, ...], conversionWindow: '7d', range, filters? }`\n" +
        "  `steps` is 2–10 ordered event names. `conversionWindow` is Nd|Nh|Nm (default '7d').\n" +
        "  Returns per-step counts, %, drop-off, and overallConversion.\n\n" +
        "**retention** — cohort grid showing % of users returning after N periods.\n" +
        "  `{ kind: 'retention', cohortEvent, returnEvent, interval: 'day'|'week', range, filters? }`\n" +
        "  Returns `cohorts[]` each with `period`, `size`, `retention[offset]`.\n\n" +
        "`query.range` is either `{kind:'relative', last:'today'|'yesterday'|'7d'|'30d'|'90d'|'1h'}` or " +
        "`{kind:'absolute', fromIso: iso, toIso: iso}`. The day-grained presets are LOCAL-CALENDAR windows " +
        "resolved in the project timezone, not `now − N×24h`. `'24h'` is still accepted but is LEGACY: it is a " +
        "rolling 24-hour window, so it can never be a DAU (a DAU is a count over a COMPLETE local day) — " +
        "prefer `'yesterday'` for the latest finished day, `'today'` for today so far.\n\n" +
        "A `timeseries` result carries the server's own window arithmetic: `completeThroughIso` / " +
        "`completeDays` (the complete-local-day span every mean and total is taken over — points at or after " +
        '`completeThroughIso` are "today so far"), `incompleteFromIso` (first still-in-progress bucket), ' +
        "`previousFromIso` / `previousToIso` (the comparison window; both absent = no honest comparison exists, " +
        "so report no delta), and `dataCoverageFromIso` — the earliest instant YOU can be answered for: the " +
        "later of storage retention, the project's creation, and your PLAN's retention window (first instant " +
        "of local day today−N; 30 days on Free/Hobby/Solo, 90 on Team). A window starting before it is " +
        "TRUNCATED (leading zero buckets are gap-fill, not idle periods). Never do this arithmetic yourself.\n" +
        "  A query starting before your plan's cutoff is REFUSED: HTTP 400 `QUERY_ERROR` with " +
        "`error.details.reason: 'range_beyond_retention'` (message: 'Requested range starts before your <plan> " +
        "plan's N-day retention window.'). That is an answer, not a transient error — do not " +
        "retry; for a comparison window it means 'no comparable prior data' (report no delta). " +
        "A relative preset at `interval: 'week'` always starts on a whole local week: if the plan cutoff falls " +
        "mid-week the window starts at the NEXT whole week (shorter than asked — `completeDays` says by how " +
        "much), never with a partial week drawn as a whole one.\n\n" +
        "`filters` is an array of `{field, op, value}`; field names are either a top-level column " +
        "(`app_version`, `os_version`, `sdk_version`, `platform`, `country`, `device_type`, ...) or a dot-path " +
        "(e.g. 'event_properties.course_slug').\n\n" +
        "Ordered filters (`gt`/`gte`/`lt`/`lte`) on `app_version`, `os_version`, `sdk_version`, or one of the " +
        "three allowlisted `event_context` version paths (`app.version`, `sdk.version`, `device.os_version`) " +
        "compare the operand as a VERSION, not a plain number — '2.10.0' correctly sorts after '2.9.0'. The " +
        "operand must be a comparable version (1-8 dot-separated numeric components, e.g. '2.10.0' or the " +
        "integer 9); a prerelease suffix, a non-integer number, or a malformed string is rejected before the " +
        "request reaches the server. A `timeseries` result can carry `excludedInvalidVersionCount` — rows that " +
        "matched every other filter/scope but had a stored version value that wasn't comparable " +
        "(malformed/prerelease/SHA), present only when the query had at least one such ordered version filter.",
      inputSchema: insightsToolInputSchema,
      async handler(input) {
        const { environment, environment_id, ...request } = input;
        const refusal =
          (input.query.kind === "numeric_property" &&
            numericPropertyCombinationError(input.query)) ||
          (input.query.kind === "compare" && compareCombinationError(input.query));
        if (refusal) return { content: [{ type: "text", text: refusal }], isError: true };
        const selection = await environments.select({ environment, environment_id }, "key");
        if (!selection.ok) return selection.result;
        const { scope } = selection;
        const body =
          scope.kind === "one" && scope.send ? { ...request, environment_id: scope.send } : request;
        const res = await api.post<InsightsQueryEnvelope>("/v1/insights/query", body);
        // Timeseries: series.name comes from a group-by over customer-controlled
        // event_properties (UTM values, custom prop names). Strip
        // dangerous code points before structuredContent exposes the
        // result to the host LLM.
        // Every kind that carries `series` (timeseries, numeric_property, ratio, and any future one).
        if ("series" in res.data) {
          sanitizeUntrustedFields(res.data, ["series.*.name"]);
        }
        // Compare: both arm values are customer-controlled property values, echoed at three places.
        if (res.data.kind === "compare") {
          sanitizeUntrustedFields(res.data, ["control", "treatment", "window.arms.*.label"]);
        }
        // Funnel: step event names come from the query input (server-validated),
        // not from raw DB text. No sanitization needed beyond what the schema
        // enforces at input time.
        // A compare result carries its own whole-window bounds on `window` (its series follows the base query).
        const span = res.data.kind === "compare" ? res.data.window : res.data;
        const where = `${describeScope(scope)}, ${span.fromIso} → ${span.toIso}`;
        const lead = isEmptyInsightsResult(res.data)
          ? res.data.kind === "numeric_property"
            ? numericEmptyLead(res.data, input.query, where)
            : res.data.kind === "ratio"
              ? ratioEmptyLead(res.data, where)
              : res.data.kind === "compare"
                ? compareEmptyLead(res.data, where)
                : `0 events in ${where}. If you expected data, it may be in another environment: \`environment_list\` shows them.`
          : `Read from ${where}.`;
        return {
          content: [
            { type: "text", text: `${lead}\n${summarizeInsightsResult(res.data, input.query)}` },
          ],
          structuredContent: { environment: scopeStructured(scope), result: res.data },
        };
      },
    }),
  ];
}
