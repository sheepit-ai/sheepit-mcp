# `src/vendor/` — vendored Sheepit API-contract schemas

These files are **vendored copies** of the Zod request-schemas that the
Sheepit API publishes as its public contract. They were previously imported
from an internal workspace package; they are copied here so this package
builds standalone with zero private dependencies.

Nothing in this directory is secret — every schema here describes the shape
of a request body the public Sheepit API already accepts and documents. The
vendored set is intentionally minimal: only the schemas the MCP tools
actually send, plus their transitive Zod dependencies.

## Files

| File                     | Contract                                                  |
| ------------------------ | --------------------------------------------------------- |
| `rule-conditions.ts`     | `RuleCondition[]` predicate shape (audiences, filters)    |
| `insights-query.ts`      | the Insights Query DSL (timeseries) + widget viz/position |
| `campaign-schemas.ts`    | campaign create / update / archive / list                 |
| `user-group-schemas.ts`  | user-group create / list                                  |
| `flag-schemas.ts`        | flag create / update / list                               |
| `rule-schemas.ts`        | Rule (one Rule → many flags) create / update / list       |
| `experiment-schemas.ts`  | experiment create / update / list + flag bindings         |
| `feedback-schemas.ts`    | feedback status/type vocabulary (`feedback_list` filters) |
| `dashboard-schemas.ts`   | dashboard + widget CRUD + insights-query request          |
| `dashboard-templates.ts` | starter-dashboard blueprints                              |
| `index.ts`               | thin barrel — re-exports exactly what the tools import    |

## Keeping in sync

If the Sheepit API tightens or extends one of these request schemas, mirror
the change here. The server is always the source of truth — these copies are
a build-time convenience, not an independent contract. A mismatch surfaces as
a `400 VALIDATION_ERROR` from the API, which is the safe failure mode (the
server re-validates every request regardless of what this client sends).

**`insights-query.ts` is checked mechanically.**
[`insights-query.contract.test.ts`](./insights-query.contract.test.ts) reads
the shared source by relative path (no workspace dependency — a `*.test.ts` is
excluded from both `tsconfig.json` and the `tsup` bundle, so nothing reaches
`dist`) and fails on drift in `intervalSchema`'s options, `relativeRangeSchema`'s
options, `timeseriesQuerySchema`'s key set, and — since the 2026-09-23 round —
the **parsed default VALUES** for `timeseries`/`funnel`/`retention`, and for `numeric_property` its stat/unit enums, `value` variants and field cap. The
value-level assertion exists because the earlier key-set-only guard stayed green
while a default drifted, which is how a summed `COUNT(DISTINCT …)` shipped.

Scope note: it covers the SIX kinds MCP sends (`timeseries`, `numeric_property`, `ratio`, `compare`, `funnel`, `retention`). Divergence: `insights_query` accepts `numeric_property`, `ratio` and `compare`, but the widget tools (`widget_create`, `widget_update`, `dashboard_materialize`) parse a narrowed `widgetQuerySchema` (timeseries | funnel | retention) in `dashboard-schemas.ts`, because the vendored widget type/viz enums omit them. Shared's other kinds —
`build_outcomes`, and the `/app` KPI tiles' own queries `error_free_users`
(since 2026-09-28) and `revenue` (since 2026-09-29), and `product_health`
(2026-10-07; a widget type since SCM PR5) — are deliberately not
vendored, so the discriminated unions are not expected to match and are not
compared. Since overview PR9 (2026-10-06) the two KPI kinds ARE widget types
a dashboard can save, and the vendored `widgetTypeSchema` / `widgetVizSchema`
still omit them on purpose: no tool sends them, and `dashboard_get` reads a
saved one without parsing it. Add a kind here only when a tool actually sends
it, and extend that test in the same change.

**`dashboard-templates.ts` is checked mechanically too.**
[`dashboard-templates.contract.test.ts`](./dashboard-templates.contract.test.ts)
deep-compares every blueprint (ids, metadata, each widget's name / query / viz /
position) with the shared source, and runs every widget through the vendored
`createWidgetSchema` the `widget_create` tool sends it through. Comments may
differ; data may not. Added after the hand mirror kept every template counting
DAU by `anonymous_id` once the dashboards had moved to the `subject` unit.

**`dashboard-schemas.ts` is guarded for the materialize contract only.**
[`dashboard-schemas.contract.test.ts`](./dashboard-schemas.contract.test.ts)
compares `dashboardMaterializeSchema` / `materializeWidgetSchema` (key sets plus
accept/reject and parsed output on a probe matrix) with
`packages/shared/src/insights/materialize.ts`. The lineage validator
`validateMaterializeLineage` is not vendored (it needs the `overview` catalogue);
the API will run it when lineage is persisted (PR6a). The other schemas in that file are still hand-mirrored.

**`rule-schemas.ts` is checked mechanically.**
[`rule-schemas.contract.test.ts`](./rule-schemas.contract.test.ts) compares the
create / update / list schemas with `packages/shared/src/schemas/project-rules.ts`
(key sets plus accept/reject on a probe matrix). Two divergences are named in the
test and nowhere else allowed: the vendor omits shared's create defaults so the
server applies its own, and it refuses a `null` or non-finite `value` that shared
lets through and the API then refuses (400 `VALUE_TYPE_MISMATCH`).

The other files in this directory have no such guard yet — mirror them by hand
and diff against the shared source.
