/**
 * Barrel for the vendored Sheepit API-contract schemas.
 *
 * Re-exports the symbols the MCP tools consume. These were previously
 * imported from an internal workspace package; they are vendored under `./`
 * so this package builds standalone. See `./README.md`.
 */

// Campaigns
export {
  archiveCampaignSchema,
  campaignListQuerySchema,
  createCampaignSchema,
  updateCampaignSchema,
} from "./campaign-schemas.js";

// User groups
export { createUserGroupSchema, userGroupListQuerySchema } from "./user-group-schemas.js";

// Flags
export { createFlagSchema, updateFlagSchema, flagListQuerySchema } from "./flag-schemas.js";

// Rules (one Rule → many flag values)
export {
  createProjectRuleSchema,
  updateProjectRuleSchema,
  ruleListQuerySchema,
  ruleFlagValueSchema,
  ruleFlagValueInputSchema,
} from "./rule-schemas.js";

// Experiments
export {
  createExperimentSchema,
  updateExperimentSchema,
  experimentListQuerySchema,
  bindExperimentFlagSchema,
  updateExperimentFlagBodySchema,
  experimentPowerSchema,
} from "./experiment-schemas.js";

// Dashboards / widgets / insights
export { compareCombinationError, numericPropertyCombinationError } from "./insights-query.js";
export {
  createDashboardSchema,
  updateDashboardSchema,
  dashboardListQuerySchema,
  createWidgetSchema,
  updateWidgetSchema,
  insightsQueryRequestSchema,
  templateIdSchema,
  dashboardMaterializeSchema,
  materializeWidgetSchema,
} from "./dashboard-schemas.js";
// The insights QUERY type, not just its schema: `summarizeInsightsResult` needs
// the aggregation to know whether the result's values may be added at all.
export type {
  CompareResult,
  ExperimentVariantDiagnostics,
  InsightsQuery,
  InsightsQueryResult,
  NumericPropertyResult,
  RatioResult,
  TimeseriesQuery,
} from "./insights-query.js";

// Dashboard templates
export { DASHBOARD_TEMPLATE_BLUEPRINTS, findTemplateBlueprint } from "./dashboard-templates.js";
export type { DashboardTemplateBlueprint, DashboardTemplateWidget } from "./dashboard-templates.js";

// Experiment end + guardrails (EX-24)
export { experimentEndInputSchema } from "./experiment-end-schemas.js";
export {
  experimentGuardrailsSetInputSchema,
  guardrailPolicyGetInputSchema,
  guardrailExceptionListInputSchema,
} from "./guardrail-schemas.js";
