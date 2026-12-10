/** Vendored widget viz / type / position. Mirrors `packages/shared/src/insights/query-widgets.ts` (a subset: no widget type for the kinds no MCP tool saves); aggregator: `insights-query.ts`. */
import { z } from "zod";

// ── Visualization config (query says WHAT, viz says HOW) ─────────────────

export const widgetChartTypeSchema = z.enum([
  "line",
  "bar",
  "area",
  "stacked_bar",
  /**
   * Display the result as a single big number (sum / last value of the
   * timeseries) — KPI tile. The query is still a timeseries; only the
   * presentation collapses to a scalar + a small sparkline.
   */
  "single_metric",
]);
export type WidgetChartType = z.infer<typeof widgetChartTypeSchema>;

export const timeseriesVizSchema = z.object({
  kind: z.literal("timeseries"),
  chartType: widgetChartTypeSchema.default("line"),
  /** Optional Y-axis label. */
  yLabel: z.string().max(60).optional(),
});
export type TimeseriesViz = z.infer<typeof timeseriesVizSchema>;

export const funnelVizSchema = z.object({
  kind: z.literal("funnel"),
  showCounts: z.boolean().default(true),
});
export type FunnelViz = z.infer<typeof funnelVizSchema>;

export const retentionVizSchema = z.object({
  kind: z.literal("retention"),
  colorScale: z.enum(["heatmap", "none"]).default("heatmap"),
});
export type RetentionViz = z.infer<typeof retentionVizSchema>;

export const widgetVizSchema = z.discriminatedUnion("kind", [
  timeseriesVizSchema,
  funnelVizSchema,
  retentionVizSchema,
]);
export type WidgetViz = z.infer<typeof widgetVizSchema>;

// ── Widget type ────────────────────────────────────────────────────────

export const widgetTypeSchema = z.enum(["timeseries", "funnel", "retention"]);
export type WidgetType = z.infer<typeof widgetTypeSchema>;

// ── Widget position (react-grid-layout convention) ─────────────────────

export const widgetPositionSchema = z.object({
  x: z.number().int().min(0).max(48),
  y: z.number().int().min(0).max(1024),
  w: z.number().int().min(1).max(48),
  h: z.number().int().min(1).max(48),
});
export type WidgetPosition = z.infer<typeof widgetPositionSchema>;
