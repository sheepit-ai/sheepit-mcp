/**
 * Dashboard template blueprints — vendored from the Sheepit API contract.
 *
 * These are the "starter dashboards" a project can be seeded with. Each
 * blueprint is UI-agnostic: it describes the dashboard NAME, DESCRIPTION,
 * ICON, and the full WIDGET SET (each widget = a query + viz + position),
 * nothing more. The MCP `dashboard_template_list` / `dashboard_template_get`
 * tools read these so an LLM can "show me the templates" → "create one."
 *
 * The three starter templates:
 *   1. friction         — rage clicks, dead clicks, page leaves, signup errors
 *   2. errors           — error rate + version breakdown
 *   3. device-breakdown — OS / device / SDK composition (bar charts)
 *
 * Adding a template = append a `DashboardTemplateBlueprint` to
 * `DASHBOARD_TEMPLATE_BLUEPRINTS`; the MCP tool picks it up automatically.
 *
 * 🔴 This is a VENDORED COPY of `packages/shared/src/dashboards/templates.ts`
 * (see `../vendor/README.md` "Keeping in sync") — appending a blueprint
 * there does NOT reach this file or the MCP tools. Mirror every change here
 * too, same as the sibling `insights-query.ts` vendored copy.
 */

import type { TimeseriesQuery, WidgetViz, WidgetPosition } from "./insights-query.js";

/** Mirror of shared's `SUBJECT_FIELD` (`insights/query-kinds.ts`): the
 *  synthetic unique-USER field, `COALESCE(user_id, anonymous_id)`. */
const SUBJECT_FIELD = "subject";

// ── Public types ────────────────────────────────────────────────────────

export interface DashboardTemplateWidget {
  /** `<templateId>/<semantic-name>` — the join key a materialized widget persists as
   *  `template_slot_id`. Globally unique, derived from WHAT the widget shows, never from its
   *  index or position, so reordering or inserting widgets never renames one. NEVER reuse an
   *  id for a different metric; retiring a widget retires its id. */
  slotId: string;
  /** Optional — empty string lets the renderer derive a name from the query. */
  name: string;
  query: TimeseriesQuery;
  viz?: WidgetViz;
  position: WidgetPosition;
}

/** Mirror of shared's `TemplateParam` (`dashboards/template-params.ts`). Every shared template that takes params is
 *  `webOnly` today, so none reaches this registry; the field is typed so `dashboard_template_get` shows it when one does. */
export interface TemplateParam {
  id: string;
  label: string;
  kind: "experiment_key" | "event" | "property";
  default?: string;
}

export interface DashboardTemplateBlueprint {
  /** Stable id (kebab-case). Used by the picker, the MCP tool, and any
   *  future "is_template" rows seeded into a real project. */
  id: string;
  /** Bumped whenever the widget set changes (a slot added, removed or re-meant); persisted as
   *  `dashboards.source_template_version` so "update from template" can diff against it. */
  version: number;
  name: string;
  /** Short, scannable subtitle (≤ 60 chars typical). */
  tagline: string;
  /** Longer paragraph shown on hover/preview. */
  description: string;
  /** Single emoji shown in the picker tile. */
  icon: string;
  params?: TemplateParam[];
  widgets: DashboardTemplateWidget[];
}

// ── Helpers ─────────────────────────────────────────────────────────────

function tsCount(
  event: string,
  opts: {
    interval?: TimeseriesQuery["interval"];
    range?: "1h" | "24h" | "7d" | "30d" | "90d";
    breakdown?: string;
    /** `breakdownLimit`: top N values + one "(other)" series. */
    limit?: number;
    filters?: TimeseriesQuery["filters"];
  } = {},
): TimeseriesQuery {
  return {
    kind: "timeseries",
    event,
    filters: opts.filters ?? [],
    interval: opts.interval ?? "day",
    range: { kind: "relative", last: opts.range ?? "30d" },
    aggregation: { kind: "count" },
    ...(opts.breakdown ? { breakdownProperty: opts.breakdown } : {}),
    ...(opts.breakdown && opts.limit ? { breakdownLimit: opts.limit } : {}),
  };
}

function tsUnique(
  event: string,
  field: string,
  opts: {
    interval?: TimeseriesQuery["interval"];
    range?: "1h" | "24h" | "7d" | "30d" | "90d";
    breakdown?: string;
    /** `breakdownLimit`: top N values + one "(other)" series. */
    limit?: number;
  } = {},
): TimeseriesQuery {
  return {
    kind: "timeseries",
    event,
    filters: [],
    interval: opts.interval ?? "day",
    range: { kind: "relative", last: opts.range ?? "30d" },
    aggregation: { kind: "count_distinct", field },
    ...(opts.breakdown ? { breakdownProperty: opts.breakdown } : {}),
    ...(opts.breakdown && opts.limit ? { breakdownLimit: opts.limit } : {}),
  };
}

const lineViz: WidgetViz = { kind: "timeseries", chartType: "line" };
const areaViz: WidgetViz = { kind: "timeseries", chartType: "area" };
const tileViz: WidgetViz = { kind: "timeseries", chartType: "single_metric" };
const barViz: WidgetViz = { kind: "timeseries", chartType: "bar" };

// ── Friction ────────────────────────────────────────────────────────────

const friction: DashboardTemplateBlueprint = {
  id: "friction",
  version: 1,
  name: "Friction",
  tagline: "Where users abandon — page leaves, rage clicks, dead clicks",
  description:
    "Powered by the universal SDK frustration events ($rage_click, $dead_click, $page_leave). Every customer using @sheepit-ai/sdk-js gets these events for free.",
  icon: "🥲",
  widgets: [
    {
      name: "Rage clicks (7d)",
      slotId: "friction/kpi.rage-clicks",
      query: tsCount("$rage_click", { interval: "day", range: "7d" }),
      viz: tileViz,
      position: { x: 0, y: 0, w: 3, h: 2 },
    },
    {
      name: "Dead clicks (7d)",
      slotId: "friction/kpi.dead-clicks",
      query: tsCount("$dead_click", { interval: "day", range: "7d" }),
      viz: tileViz,
      position: { x: 3, y: 0, w: 3, h: 2 },
    },
    {
      name: "Page leaves (7d)",
      slotId: "friction/kpi.page-leaves",
      query: tsCount("$page_leave", { interval: "day", range: "7d" }),
      viz: tileViz,
      position: { x: 6, y: 0, w: 3, h: 2 },
    },
    {
      name: "Signup validation errors (7d)",
      slotId: "friction/kpi.signup-errors",
      query: tsCount("signup_validation_error", { interval: "day", range: "7d" }),
      viz: tileViz,
      position: { x: 9, y: 0, w: 3, h: 2 },
    },
    {
      name: "Rage clicks per day",
      slotId: "friction/trend.rage-clicks",
      query: tsCount("$rage_click", { interval: "day", range: "7d" }),
      viz: lineViz,
      position: { x: 0, y: 2, w: 6, h: 3 },
    },
    {
      name: "Dead clicks per day",
      slotId: "friction/trend.dead-clicks",
      query: tsCount("$dead_click", { interval: "day", range: "7d" }),
      viz: lineViz,
      position: { x: 6, y: 2, w: 6, h: 3 },
    },
    {
      name: "Signup errors by reason",
      slotId: "friction/breakdown.signup-errors-by-reason",
      query: tsCount("signup_validation_error", {
        interval: "day",
        range: "7d",
        breakdown: "event_properties.reason",
      }),
      viz: lineViz,
      position: { x: 0, y: 5, w: 12, h: 3 },
    },
  ],
};

// ── Errors & Health ─────────────────────────────────────────────────────

const errors: DashboardTemplateBlueprint = {
  id: "errors",
  version: 1,
  name: "Errors & Health",
  tagline: "Error rate + uncaught failures by version",
  description:
    "Built on universal SDK error capture. Per-release breakdown helps you spot when a deploy regresses. Add a release_id filter to drill into a specific version.",
  icon: "🚨",
  widgets: [
    {
      name: "Errors (24h)",
      slotId: "errors/kpi.errors-24h",
      query: tsCount("$error", { interval: "hour", range: "24h" }),
      viz: tileViz,
      position: { x: 0, y: 0, w: 3, h: 2 },
    },
    {
      name: "HTTP errors (24h)",
      slotId: "errors/kpi.http-errors-24h",
      query: tsCount("$http_error", { interval: "hour", range: "24h" }),
      viz: tileViz,
      position: { x: 3, y: 0, w: 3, h: 2 },
    },
    {
      name: "Errors per hour",
      slotId: "errors/trend.errors",
      query: tsCount("$error", { interval: "hour", range: "24h" }),
      viz: areaViz,
      position: { x: 6, y: 0, w: 6, h: 2 },
    },
    {
      name: "Errors by app version",
      slotId: "errors/breakdown.errors-by-app-version",
      query: tsCount("$error", {
        interval: "hour",
        range: "24h",
        breakdown: "app_version",
      }),
      viz: lineViz,
      position: { x: 0, y: 2, w: 12, h: 3 },
    },
    {
      name: "HTTP errors by status",
      slotId: "errors/breakdown.http-errors-by-status",
      query: tsCount("$http_error", {
        interval: "hour",
        range: "24h",
        breakdown: "event_properties.status",
      }),
      viz: lineViz,
      position: { x: 0, y: 5, w: 12, h: 3 },
    },
  ],
};

// ── Device Breakdown ────────────────────────────────────────────────────
//
// Who's actually using the product — the six device dimensions shipped in
// PR #983 (os_name, os_version, device_model, device_type, sdk_name,
// sdk_version), each as its own composition (bar) chart rather than a
// time series, so "what's my OS/device/SDK mix" reads at a glance.
//
// Built on `$session_start` (universal — every customer on any SDK gets
// it) with a `count_distinct(subject)` aggregation (unique USERS —
// `COALESCE(user_id, anonymous_id)`).

const deviceBreakdown: DashboardTemplateBlueprint = {
  id: "device-breakdown",
  version: 1,
  name: "Device Breakdown",
  tagline: "OS, device, and SDK mix across your install base",
  description:
    "Composition charts for the six device dimensions every SDK reports: OS name + version, device model + form factor, and which SDK (+ version) sent the event. Useful for prioritizing OS support, catching a bad SDK version rollout, or spotting a device class that's underperforming.",
  icon: "📱",
  widgets: [
    {
      name: "Sessions by OS",
      slotId: "device-breakdown/breakdown.os",
      query: tsUnique("$session_start", SUBJECT_FIELD, {
        interval: "day",
        range: "30d",
        breakdown: "os_name",
      }),
      viz: barViz,
      position: { x: 0, y: 0, w: 6, h: 3 },
    },
    {
      name: "Sessions by OS version",
      slotId: "device-breakdown/breakdown.os-version",
      // No `limit`: a new OS release starts at the lowest volume and would be
      // the first value merged into "(other)" (same reason as app_version).
      query: tsUnique("$session_start", SUBJECT_FIELD, {
        interval: "day",
        range: "30d",
        breakdown: "os_version",
      }),
      viz: barViz,
      position: { x: 6, y: 0, w: 6, h: 3 },
    },
    {
      name: "Sessions by device type",
      slotId: "device-breakdown/breakdown.device-type",
      query: tsUnique("$session_start", SUBJECT_FIELD, {
        interval: "day",
        range: "30d",
        breakdown: "device_type",
      }),
      viz: barViz,
      position: { x: 0, y: 3, w: 6, h: 3 },
    },
    {
      name: "Sessions by device model",
      slotId: "device-breakdown/breakdown.device-model",
      query: tsUnique("$session_start", SUBJECT_FIELD, {
        interval: "day",
        range: "30d",
        breakdown: "device_model",
        limit: 20,
      }),
      viz: barViz,
      position: { x: 6, y: 3, w: 6, h: 3 },
    },
    {
      name: "Sessions by SDK",
      slotId: "device-breakdown/breakdown.sdk",
      query: tsUnique("$session_start", SUBJECT_FIELD, {
        interval: "day",
        range: "30d",
        breakdown: "sdk_name",
      }),
      viz: barViz,
      position: { x: 0, y: 6, w: 6, h: 3 },
    },
    {
      name: "Sessions by SDK version",
      slotId: "device-breakdown/breakdown.sdk-version",
      query: tsUnique("$session_start", SUBJECT_FIELD, {
        interval: "day",
        range: "30d",
        breakdown: "sdk_version",
      }),
      viz: barViz,
      position: { x: 6, y: 6, w: 6, h: 3 },
    },
  ],
};

// ── Registry ────────────────────────────────────────────────────────────

export const DASHBOARD_TEMPLATE_BLUEPRINTS: DashboardTemplateBlueprint[] = [
  friction,
  errors,
  deviceBreakdown,
];

export function findTemplateBlueprint(id: string): DashboardTemplateBlueprint | undefined {
  return DASHBOARD_TEMPLATE_BLUEPRINTS.find((t) => t.id === id);
}
