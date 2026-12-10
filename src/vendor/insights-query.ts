/**
 * Insights Query DSL — vendored from the Sheepit API contract.
 *
 * A discriminated union of analysis "kinds" that widgets request from the
 * server. The server pattern-matches on `kind`, builds a parameterized SQL
 * query against the event store, and returns shaped data. Customers never
 * write raw SQL — every query is encoded as one of these shapes.
 *
 * Shipped kinds: timeseries, numeric_property, ratio, compare, funnel, retention.
 * Unrecognized `kind` values are a 400 (no graceful forward-compat — the
 * server tells the client to upgrade).
 *
 * Keep in sync with `packages/shared/src/insights/query.ts` — a thin
 * re-export aggregator (2026-09-14) over sibling part files
 * (`query-filters.ts`, `query-time.ts`, `query-kinds.ts`, `query-results.ts`,
 * `query-batch.ts`, `query-widgets.ts`); diff against those, not `query.ts`
 * itself. `insights-query.contract.test.ts` in this directory enforces it.
 *
 * 🔴 Split by concern (2026-11-26), behavior unchanged; this file only re-exports. Parts:
 * `insights-query-base.ts` (filters, time), `-kinds.ts` (per-kind schemas), `-compare.ts` (the `compare` kind, schema and result), `-union.ts` (the `InsightsQuery`
 * union), `-results.ts` (result shapes), `-widgets.ts` (viz / type / position).
 */

export * from "./insights-query-base.js";
export * from "./insights-query-kinds.js";
export * from "./insights-query-compare.js";
export * from "./insights-query-union.js";
export * from "./insights-query-results.js";
export * from "./insights-query-widgets.js";
