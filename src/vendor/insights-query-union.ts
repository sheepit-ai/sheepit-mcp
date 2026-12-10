/** The vendored `InsightsQuery` discriminated union over the kinds MCP sends. Mirrors the union in `packages/shared/src/insights/query-kinds.ts`; aggregator: `insights-query.ts`. */
import { z } from "zod";
import {
  timeseriesQuerySchema,
  numericPropertyQuerySchema,
  ratioQuerySchema,
  funnelInsightsQuerySchema,
  retentionInsightsQuerySchema,
} from "./insights-query-kinds.js";
import { compareQuerySchema } from "./insights-query-compare.js";

export const insightsQuerySchema = z.discriminatedUnion("kind", [
  timeseriesQuerySchema,
  numericPropertyQuerySchema,
  ratioQuerySchema,
  compareQuerySchema,
  funnelInsightsQuerySchema,
  retentionInsightsQuerySchema,
]);
export type InsightsQuery = z.infer<typeof insightsQuerySchema>;
