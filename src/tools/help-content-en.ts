/**
 * English content for `sheepit_help` and `sheepit_quickstart`.
 *
 * **File-budget exemption:** this is a pure i18n data file — no logic
 * (imports: types + the SDK pins in `../lib/sdk-versions.ts`).
 * The 800-LOC cap in CLAUDE.md applies to code
 * complexity; data fixtures (the spirit of the "Generated files +
 * shared-type aggregators are exempt" clause) shouldn't pay the same
 * tax. Sister file: `help-content-es.ts`. Tool wiring + the language
 * arg lives in the slim `help.ts`.
 *
 * Stable contract:
 *   - `HELP_TOPICS` is the canonical topic enum. `help-content-es.ts`
 *     MUST cover every key — drift is caught at type-check time via
 *     the `Record<(typeof HELP_TOPICS)[number], string>` index.
 *   - `QUICKSTART_RECIPES` is the canonical recipe enum. Same drift
 *     guarantee for `help-content-es.ts`.
 *   - Translations may localize prose freely but MUST keep tool names,
 *     code fences, endpoint paths, env vars, and identifier strings
 *     byte-identical to the English source — those are addressable
 *     contracts, not human prose.
 */

import { KILL_SWITCH_HELP_EN } from "./help-kill-switch.js";
import { SELF_HOST_SDK_PATHS } from "./help-self-host-sdk-paths.js";
import { FEEDBACK_HELP_EN, IN_APP_FEEDBACK_HELP_EN } from "./help-feedback-content.js";
import { TOOL_COUNT, BYOC_REQUIRED_ENV, BYOC_SERVICES } from "../generated/build-meta.js";
import {
  SWIFT_SDK_VERSION,
  DOTNET_SDK_VERSION,
  LLMS_TXT_URL,
  sdkDocUrl,
} from "../lib/sdk-versions.js";

export const HELP_TOPICS = [
  "overview",
  "campaigns",
  "dashboards",
  "insights",
  "feedback",
  "in_app_feedback",
  "credentials",
  // Integration-coach topics — teach the LLM how to instrument the
  // customer's app correctly, not just how to drive the platform.
  "sdk_integration",
  "event_conventions",
  "flag_patterns",
  "debugging_with_sheepit",
  // Self-host (BYOC) topics — the customer RUNS the platform, not just
  // uses it. These answer install/operate questions with no live install
  // to query, which is why the content is static and needs no credentials.
  "self_host_install",
  "self_host_operate",
  "self_host_aws",
  "self_host_troubleshoot",
] as const;

export const QUICKSTART_RECIPES = [
  "measure_a_campaign",
  "create_dashboard",
  "analyze_signups",
  "ship_feedback",
  // Integration recipes — concrete N-step recipes for adding Sheepit
  // capabilities to the customer's codebase.
  "instrument_signup_funnel",
  "add_first_flag",
  "wire_release_health",
  "diagnose_a_regression",
] as const;

export const HELP_BODY_EN: Record<(typeof HELP_TOPICS)[number], string> = {
  overview: `# Sheepit MCP — what you can do

You are connected to a Sheepit project as an authenticated user. From this conversation
you can:

  • **Measure campaigns you run elsewhere** — Sheepit never sends email, push, SMS,
    webhooks or ads. You send from your own tools; register the campaign key here,
    tag links with \`utm_campaign=<key>\`, and read what follows with \`insights_query\`.
  • **Compose analytics dashboards** — create dashboards, add widgets, run ad-hoc
    timeseries queries against \`events_raw\`.
  • **Capture pain points** — when something is awkward or broken, call
    \`feedback_submit\` without context-switching; it is stored in your project and
    project admins read it with \`feedback_list\`.
  • **Target flags with Rules** — one Rule turns many flags on (or sets their
    values) for the users it matches, e.g. a user group of internal testers.

${TOOL_COUNT} tools are registered, including:
  - 2  environment_*    (list / use) — the project's environments (slug, name,
                         id), which one calls resolve to, and a global default
                         set once with \`environment_use\`; pass a slug as
                         \`environment\` to any tool that takes one
  - 3  rule_*           (list / create / update) — one Rule, many flags
  - 6  campaign_*       (list / get / create / update / archive / results) —
                         registry + read-only results; nothing here sends
  - 12 dashboard / widget / insights tools (list / get / create / update / delete /
                         template_list / template_get / widget_create / widget_update /
                         widget_delete / insights_query / dashboard_materialize); also store_connection_status (read-only)

Common workflows have ready recipes — call \`sheepit_quickstart\` with one of:
  measure_a_campaign, create_dashboard, analyze_signups, ship_feedback.

For a deep dive into one area, call \`sheepit_help\` with a topic:
  campaigns, dashboards, insights, feedback, in_app_feedback, credentials.

Building bug reports with screenshots into the customer's own app (shake to report,
a "send feedback" form) is \`in_app_feedback\`, not \`feedback_submit\`.`,

  campaigns: `# Campaigns (measurement, not sending)

Sheepit **never sends**. A campaign here is a registry entry — a stable \`key\`, a
name, a goal and a success metric — that lets Sheepit measure traffic and
conversions from sends the customer makes in their own email / ads / push tool.

## Tools

  campaign_list · campaign_get · campaign_create · campaign_update ·
  campaign_archive · campaign_results

Mutations are only allowed while the campaign is **draft** or **paused**. There
is no launch / pause / resume / complete / preview tool and no destinations:
older MCP versions get HTTP 410 \`feature_removed\` from those endpoints.

## Tagging

Put \`utm_campaign=<key>\` (plus \`utm_source\` / \`utm_medium\`) on every link in the
customer's own tool. The SDK captures UTMs at session start, so events carry
\`event_context.attribution.utm_campaign\`.

## Reading results

Use \`insights_query\` filtered or broken down by
\`event_context.attribution.utm_campaign\`. See the \`measure_a_campaign\` recipe.

## Method honesty

A per-campaign number is **observational**: it counts what arrived tagged with the
key, not what the campaign caused. Never call it "lift" — lift needs a powered,
randomized holdout. Attribution here is the UTM on the converting session; a
conversion in a later untagged session is not credited to the campaign.`,

  dashboards: `# Dashboards + widgets + insights

Multi-tenant analytics — same shape as PostHog / Mixpanel / Amplitude. A
**dashboard** is project-scoped + holds N widgets. A **widget** has a Zod-validated
query (kind: \`timeseries\` in v1) + a viz spec (line / bar / area / single_metric).

## Templates

Don't start from scratch. \`dashboard_template_list\` enumerates the seed
blueprints (Friction / Errors & Health / Device Breakdown). \`dashboard_template_get\` returns the full widget specs so you can
cherry-pick or materialize the whole template.

## Critical correctness rule (locked)

DAU = \`count_distinct subject\` of \`$session_start\` over ONE COMPLETE local day.
\`subject\` is the synthetic field \`COALESCE(user_id, anonymous_id)\`. Neither
half is correct alone:
  count_distinct subject       → "Daily Active Users"   ← use this
  count_distinct user_id       → "Daily Active Signed-In Users" (misses every
                                 anonymous reader: marketing, catalog, preview)
  count_distinct anonymous_id  → OVER-COUNTS: one signed-in person is counted
                                 once per anonymous id the SDK's \`reset()\`
                                 minted for them, so the number is not a
                                 people count at all
An earlier revision of this page asserted \`anonymous_id\` as the locked rule.
That was wrong and is superseded (founder decision, 2026-09-23): \`subject\` is
the unit everywhere — the dashboard tiles, \`insights_query\`, and the widget
DSL.

"Daily" is load-bearing: a DAU is a count over a FINISHED local day, so the
latest DAU is \`range: yesterday\`, and a multi-day window's distinct count is
the MAU form (\`interval: "total"\` + \`completeDaysOnly: true\`) — never a sum
or a mean of per-day distinct counts.

## Ad-hoc analytics: insights_query

The LLM power tool. Runs an arbitrary timeseries query against \`events_raw\` so
you can answer "did signups dip yesterday?" / "errors-per-hour by app version?"
without opening a UI. JSON-base allowlist is \`event_properties\` and
\`event_context\` — both addressable at any depth ≤5
(e.g. \`event_context.attribution.utm_source\`).`,

  insights: `# Insights queries

\`insights_query\` runs ad-hoc analytics. \`query.kind\` is \`"timeseries"\`,
\`"numeric_property"\`, \`"ratio"\`, \`"compare"\`, \`"funnel"\`, or \`"retention"\`.

## Wire envelope (matches \`insightsQueryRequestSchema\`)

\`insights_query\`:

\`\`\`json
{
  "environment": "prd",
  "query": {
    "kind": "timeseries",
    "event": "signup_completed",
    "interval": "day",
    "range": { "kind": "relative", "last": "30d" },
    "filters": [
      { "field": "country", "op": "eq", "value": "US" }
    ],
    "breakdownProperty": "event_properties.utm_source",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Field reference:

- \`environment\` (optional) — an environment slug from \`environment_list\`.
  Slugs differ per project: new projects get \`dev\`, \`stg\`, \`prd\`; older
  ones may use \`production\`, \`staging\`, ... Without it the query reads the global
  default saved with \`environment_use\` (or \`sheepit env use\`), and with none saved the
  API key's own environment, which is **Production** for a \`sheepit login\` key.
  \`environment_id\` (a UUID) works instead; never pass both. The result's first line names the
  environment and window it read, so an empty environment is never mistaken for
  "no data" — if it says \`0 events in Production (prd)\` and you expected data,
  call \`environment_list\` and try another environment's slug.
- \`query.kind\` — \`"timeseries"\` here (funnel + retention below).
- \`numeric_property\`: sum / avg / p50, p75, p90, p95, p99 of a numeric event property, per event or per member; percentiles are descriptive. An empty bucket is \`null\` (no statistic), never 0.
- \`ratio\` (no top-level \`event\`): \`numerator\` events (\`value\`: \`event_count\` or a numeric \`property\` sum) per distinct subject (\`COALESCE(user_id, anonymous_id)\`) of the \`denominator\` events (\`event\` absent = any event). Each side takes its own \`filters\`; top-level \`filters\` apply to both.
  Points carry \`numerator\`, \`denominator\`, \`value\` (\`null\` when the denominator is 0). The numerator is summable across buckets, the denominator is not. A subject with numerator events only is in the numerator but not the denominator. \`breakdownLimit\` ranks by scanned event volume and re-counts the \`(other)\` tail; the first and last buckets can be truncated by the window.
  For any stat with interval 'total' (both kinds), the API ends the window at the last complete local day when the window holds one, even without \`completeDaysOnly\`.
- \`compare\` (arms live on \`base\`): \`{kind:"compare", base, control, treatment, confidence?}\`; \`base\` is a \`timeseries\`, \`numeric_property\` (sum or avg per member) or \`ratio\` query whose \`breakdownProperty\` is required; \`control\` / \`treatment\` are two of its values (a property such as \`platform\`, or variants of \`experiment_variant:<key>\`). \`window\` holds each arm's \`n\` and \`value\` over the complete local days of the range (members recounted, never summed over buckets), the difference, its interval, \`detectableAt\`, and a typed \`refusal\` instead of an interval (under 30 members per arm, under 5 successes or failures, zero variance, sample-ratio mismatch, or a statement timeout). \`deltaSeries\` is the per-bucket difference, with no interval. \`method\` is \`experiment\` only for two designed arms of an \`experiment_variant\` breakdown, otherwise \`observational\` with \`confounds\`: say "difference", and "lift" only for \`experiment\`. 400 for no breakdown, equal arms, no complete day (1h / 24h / today range), or a percentile / per-event numeric base; an older API answers 400 for \`compare\`.
- \`query.event\` — event name from \`event_catalog_canonical\`.
- \`query.interval\` — \`"minute" | "hour" | "day" | "week" | "total"\`.
  \`"total"\` is not a grain: it returns ONE bucket spanning the whole range —
  the only correct way to read a whole-window \`count_distinct\`, since
  per-bucket distinct counts are not summable.
- \`query.completeDaysOnly\` (optional) — \`true\` clamps the window's END to the
  last COMPLETE local day, so a partial day never enters a total, a mean or a
  comparison. \`interval: "total"\` + \`completeDaysOnly: true\` over \`"30d"\` IS
  the MAU, in one request.
- \`query.range\` — either
  \`{kind: "relative", last: "today"|"yesterday"|"7d"|"30d"|"90d"|"1h"}\` or
  \`{kind: "absolute", fromIso: iso, toIso: iso}\`. The day-grained presets are
  LOCAL-CALENDAR windows resolved in the project timezone, not \`now − N×24h\`.
  \`"24h"\` is still accepted but is LEGACY — a rolling 24-hour window can never
  be a DAU, because a DAU is a count over a COMPLETE local day.
- \`query.filters\` (optional) — array of \`{field, op, value}\`. Field is either
  a top-level column (\`app_version\`, \`os_version\`, \`sdk_version\`, \`platform\`,
  \`country\`, \`device_type\`, ...) or a dot-path under \`event_properties\` /
  \`event_context\` (depth capped at 5). \`regex\` op rejected for DoS reasons.
- Ordered filters (\`gt\`/\`gte\`/\`lt\`/\`lte\`) on \`app_version\`, \`os_version\`,
  \`sdk_version\`, or one of the three allowlisted \`event_context\` version
  paths (\`app.version\`, \`sdk.version\`, \`device.os_version\`) compare the
  operand as a VERSION, not a plain number — \`"2.10.0"\` correctly sorts
  after \`"2.9.0"\`. The operand must be a comparable version (1–8
  dot-separated numeric components, e.g. \`"2.10.0"\` or the integer \`9\`); a
  prerelease suffix, a non-integer number, or a malformed string is
  rejected before the request is sent. The \`timeseries\` result can carry
  \`excludedInvalidVersionCount\` — rows that matched every other
  filter/scope but had a stored version value that wasn't comparable
  (malformed/prerelease/SHA), present only when the query had at least one
  such ordered version filter.
- \`query.breakdownProperty\` (optional) — single property path that splits
  the response into per-value series, one per distinct value. A \`timestamp\`
  breakdown is refused (400) for \`timeseries\`, \`numeric_property\` and \`ratio\`. \`experiment_variant:<experimentKey>\` (breakdown only; those three kinds) labels each \`user_id\` with the variant in its stored assignment record for a user-unit experiment: a variant key, \`(unassigned)\` (no matching record; anonymous events included), \`(ambiguous)\` (non-override records disagree), \`(override)\` (admin override), \`(other)\` (the \`breakdownLimit\` tail). It 400s on an unknown experiment, a device-unit one, one with a variant keyed like a label (\`experiment_variant_label_reserved\`), or an install without the \`assignment_sets\` table (the table with no matching record answers 200 with \`assignmentCoverage\` 0); events before a subject's first record are left out; the result states, as applicable, \`assignedSubjectCount\`, \`assignmentCoverage\`, \`preAssignmentEventCount\` and \`staleAssignmentSetCount\` (records for a variant the experiment no longer has; they label nobody).
- \`query.breakdownLimit\` (optional, 1–50, needs \`breakdownProperty\`) —
  keep the N values with the largest total (\`ratio\`: most scanned events) and merge the rest into one
  "(other)" series. Set it for high-cardinality fields (\`utm_campaign\`,
  \`landing_page\`); leave it off for \`app_version\`, where the newest
  release has the least volume and would be the first value merged.
- \`query.aggregation\` (timeseries only; a \`numeric_property\` query that carries it is
  rejected; optional, default \`{kind: "count"}\`) — either
  \`{kind: "count"}\` or \`{kind: "count_distinct", field: <field>}\`. For UNIQUE
  USERS the field is the synthetic \`"subject"\` (= \`COALESCE(user_id,
  anonymous_id)\`) — see the locked correctness rule above.

## Common workflows

  • "Did signups dip yesterday?" → event=signup_completed, count, interval=day,
                                    range=last 7d
  • "Errors per hour by app version" → event=$error, count, interval=hour,
                                        breakdownProperty=event_context.app.version,
                                        range=last 7d
  • "Daily active users (latest finished day)" → event=$session_start,
                                      aggregation=count_distinct subject,
                                      interval=total, range=yesterday
  • "Monthly active users" → event=$session_start,
                                      aggregation=count_distinct subject,
                                      interval=total, completeDaysOnly=true,
                                      range=last 30d
                                      (NOT interval=day then summed — a
                                       COUNT(DISTINCT …) per day is not
                                       summable)
  • "Where do US users land?" → event=$page_view,
                                 filters=[{country, eq, "US"}],
                                 breakdownProperty=event_context.attribution.landing_page

Timeseries returns gap-filled buckets — a missing time bucket renders as 0.
A \`numeric_property\` empty bucket is \`null\` (no statistic), never 0.

## Funnel

Step-to-step conversion. \`steps\` is 2–10 ordered event names;
\`conversionWindow\` is \`Nd\` | \`Nh\` | \`Nm\` (default \`"7d"\`).

\`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "funnel",
    "steps": ["signup_submitted", "signup_completed"],
    "conversionWindow": "24h",
    "range": { "kind": "relative", "last": "30d" }
  }
}
\`\`\`

## Retention

Cohort grid: % of users who did \`cohortEvent\` and came back with
\`returnEvent\` N periods later. \`interval\` is \`"day"\` or \`"week"\`.

\`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "retention",
    "cohortEvent": "signup_completed",
    "returnEvent": "$session_start",
    "interval": "week",
    "range": { "kind": "relative", "last": "90d" }
  }
}
\`\`\`

There is no "last N hours" range: relative windows are exactly
\`today\` | \`yesterday\` | \`7d\` | \`30d\` | \`90d\` | \`1h\` (plus the legacy
\`24h\`). For any other window use
\`{"kind": "absolute", "fromIso": "...", "toIso": "..."}\`.

The day-grained presets are LOCAL-CALENDAR windows, resolved server-side in
the project timezone — \`30d\` is exactly 30 local days across a DST change,
not \`now − 720h\`. Use \`yesterday\` for the latest finished day and \`today\`
for today so far; \`24h\` still resolves (saved widgets keep working) but is
a rolling window and therefore never a DAU.

The result carries the server's window arithmetic — \`completeThroughIso\` /
\`completeDays\` (what every total and mean is taken over), \`incompleteFromIso\`
(first still-in-progress bucket), \`previousFromIso\` / \`previousToIso\` (the
comparison window; both absent = no honest comparison exists, so report no
delta) and \`dataCoverageFromIso\` (see below). Read those fields; never redo
the arithmetic yourself.

\`dataCoverageFromIso\` is the earliest instant YOU can be answered for — the
later of three floors: the install's storage retention, the project's
creation, and your PLAN's retention window (the first instant of local day
\`today − N\` in the project timezone: N = 30 on Free/Hobby/Solo, 90 on Team;
self-hosted installs and exempt projects have no plan floor). Data before it
cannot be queried, not merely "does not exist": a window starting before the
storage/creation floor is TRUNCATED (its leading zero buckets are gap-fill,
not idle periods), and a request starting before the PLAN floor is refused.

## \`range_beyond_retention\` (400)

A query whose resolved window starts before your plan's retention cutoff
fails with HTTP 400, \`error.code: "QUERY_ERROR"\` and
\`error.details.reason: "range_beyond_retention"\` (inside a \`/batch\`, that
slot's \`error.details.reason\`); its message reads "Requested range starts
before your <plan> plan's N-day retention window." It is an answer, not a
transient failure — do
not retry it. For a previous-period comparison it means "no comparable prior
data": report no delta. Narrow the range to start at or after
\`dataCoverageFromIso\` to get a number.

A relative preset at \`interval: "week"\` always starts on a whole local week.
When your plan's cutoff falls mid-week, the window starts at the NEXT whole
week — shorter than asked, and \`completeDays\` says by how much — rather than
drawing a partial week as a whole one.`,

  feedback: FEEDBACK_HELP_EN,

  in_app_feedback: IN_APP_FEEDBACK_HELP_EN,

  sdk_integration: `# SDK integration playbook

Sheepit ships SDKs for every major surface. Pick the one that matches the
customer's stack:

  @sheepit-ai/sdk-js   Browser: vanilla JS, Vue, Svelte, plain HTML.
  @sheepit-ai/react    React + Next.js. Hooks useFlag, useExperiment,
                       useTrack; <Provider> at the app root.
  @sheepit-ai/server   Node server: Express / Fastify / Next.js Server
                       Actions / cron jobs (sub-export @sheepit-ai/server/nextjs).
  SheepitKit (SPM)     iOS / iPadOS / macOS / tvOS / watchOS, with crash
                       and performance modules.
  Sheepit.Sdk (NuGet)  .NET server-side: flag evaluation, analytics
                       events and revenue. You fetch the ruleset yourself (GET
                       /v1/flags/ruleset with an lp_sec_ key) and it
                       evaluates flags in-process; SheepitAnalytics sends
                       Track / Identify events and Revenue / Refund to
                       /v1/ingest with a secret key (no sessions, so
                       not DAU).
  Android              Coming soon.

## Full, current setup docs (read these first)

  Index for agents:  ${LLMS_TXT_URL}
  Per SDK (markdown, one page each; drop the .md for the HTML page):
    ${sdkDocUrl("js")}
    ${sdkDocUrl("react")}
    ${sdkDocUrl("node")}
    ${sdkDocUrl("swift")}
    ${sdkDocUrl("dotnet")}

The snippets below are the short version. If they disagree with those
pages, the pages win.

## Install

  Browser:  npm i @sheepit-ai/sdk-js
  React:    npm i @sheepit-ai/react @sheepit-ai/sdk-js   (sdk-js is a peer)
  Server:   npm i @sheepit-ai/server
  Swift (Package.swift), product \`SheepitKit\`:
    .package(url: "https://github.com/goatech-ai/sheepit-swift.git", exact: "${SWIFT_SDK_VERSION}")
  .NET:     dotnet add package Sheepit.Sdk --version ${DOTNET_SDK_VERSION}
  Pin Swift EXACTLY while the SDK is on 0.x: SPM's "up to next major"
  would pull in every future 0.x release, and 0.x is where breaking
  changes land. Every SDK except Sheepit.Sdk (which makes no network
  calls) talks to https://api.sheepit.ai by default.

## Minimal init

  Web (Next.js App Router):
    Create app/providers.tsx with "use client":
      'use client';
      import { SheepitProvider } from '@sheepit-ai/react';
      export function Providers({ children, user }) {
        return (
          <SheepitProvider
            config={{
              apiKey: process.env.NEXT_PUBLIC_SHEEPIT_KEY!,  // lp_pub_*
              appVersion: process.env.NEXT_PUBLIC_APP_VERSION,
            }}
            user={user}  // { id, traits? } or null when logged out
          >{children}</SheepitProvider>
        );
      }
    Then wrap the body in app/layout.tsx with <Providers>.

  Web (vanilla / Vite / SPA):
    Top of main.ts:
      import { Sheepit } from '@sheepit-ai/sdk-js';
      export const sheepit = Sheepit.init({
        apiKey: import.meta.env.VITE_SHEEPIT_KEY,  // lp_pub_*
        appVersion: import.meta.env.VITE_APP_VERSION,
      });
      sheepit.identify(userId, { plan: 'pro' });
      sheepit.track('checkout_started', { cart_size: 3 });
      const showNew = sheepit.flag('show_new_pricing', false);

  Server (Node, Fastify / Express / etc.):
    Top of server bootstrap, BEFORE routes:
      import { SheepitServer } from '@sheepit-ai/server';
      export const sheepit = new SheepitServer({
        apiKey: process.env.SHEEPIT_SECRET_KEY!,  // lp_sec_*
        appVersion: process.env.npm_package_version,
      });
      const on = await sheepit.flag('show_new_pricing', { userId }, false);
      const exp = await sheepit.experiment('pricing_page', userId);
    Pass a secret key (lp_sec_*) as \`apiKey\`, NEVER the publishable key
    on the server. The publishable key is for client bundles only.
    Next.js server code can skip the constructor: \`getSheepit()\` from
    \`@sheepit-ai/server/nextjs\` reads SHEEPIT_SECRET_KEY from the env.

  iOS:
    Create once (e.g. in your App struct) and inject it:
      import SheepitKit
      let sheepit = SheepitClient.create(config: .init(
        apiKey: "lp_pub_..."
      ))
      // Report an error you caught (a crash is reported automatically):
      do { try checkout() } catch {
        sheepit.captureError("Checkout failed", error: error)
      }

## Critical: appVersion

Every event SDK (sdk-js, react, server, SheepitKit) accepts an \`appVersion\` config. This MUST be a stable build
identifier (Vercel commit sha for web, semver for mobile, "vX.Y.Z" for
Node). It powers cross-release regression detection. On web and server,
if you skip it, release_id is null and the Errors-by-version + crash-free
templates report nothing. SheepitKit falls back to the bundle version.

  Web (Next.js):     bake VERCEL_GIT_COMMIT_SHA into NEXT_PUBLIC_APP_VERSION
                      via next.config.ts
  Web (Vite):        same idea, into VITE_APP_VERSION
  Server:            \`process.env.npm_package_version\` is fine for v1
  iOS:               leave appVersion unset — SheepitKit sends
                      CFBundleShortVersionString on events, crashes and
                      performance, the value \`sheepit ci release --version\`
                      registers for an Apple build. Set it only to the exact
                      string your pipeline registers instead.

## Key types

Three key types — pick the right one for the surface:
  publishable (lp_pub_*)  client-side. Browsers + mobile bundles.
                          Cannot read flag definitions / admin endpoints.
                          SAFE to embed in public bundles.
  secret      (lp_sec_*)  server-side. Full project access — except one
                          minted by \`sheepit login\`, which acts with the
                          logged-in person's own role.
                          Embed in server env vars only.
  dev         (lp_dev_*)  developer / CI. Read-only schemas + definitions.
                          Use for codegen + CI lint, not runtime.

When integrating, mint two keys: a publishable for the client + a secret
for the server.`,

  event_conventions: `# Event naming + property conventions

Sheepit is opinionated. Following these rules means the customer's events
land in pre-built dashboards, funnels, and templates without manual rework.
Breaking the rules works (events are accepted) but they're invisible to
default views.

## Event names

  ✓  snake_case          course_viewed, signup_completed, payment_succeeded
  ✓  past tense          course_viewed (NOT view_course)
  ✓  noun_verb shape     course_viewed (NOT viewed_course)
  ✗  PascalCase          UserSignedUp        — rejected by the regex
  ✗  spaces / dashes     "user signed up"    — rejected
  ✗  leading number      2fa_enabled         — rejected
  ✗  present tense       view_course         — accepted but won't match templates

Regex: \`^\\$?[a-z][a-z0-9_]{0,255}$\`. The optional \`$\` prefix is
RESERVED for system events emitted automatically by the SDK
($session_start, $page_view, $error, etc.). Customers must NOT use it.

## Property names

Same shape: snake_case, no spaces. Stable across calls — \`user_id\` (not
\`userId\`/\`UserId\`/\`user-id\`). PII goes in properties; the SDK never
strips it for you.

## Use canonical names when they exist

Before writing \`track("UserSignedUp")\`, call event_catalog_canonical.
Use canonical event names where they fit so custom queries and event-role
mappings can share a consistent vocabulary. Signup charts need a custom
widget; there is no signup starter template.

## What NOT to put in properties

  ✗ Raw search queries           leak PII / private content
  ✗ User passwords / tokens      obvious
  ✗ Full HTML / DOM blobs        bloat events_raw
  ✗ Stack traces > 8KB           truncate first
  ✗ Innertext from rage_click    auto-system fields are fine; you
                                  shouldn't add more

Instead: hash, length-only, or category. \`search_performed\` ships
\`query_length: 12, result_count: 4\` not \`query: "credit card details"\`.

## When to track client-side vs server-side

  Client-side       page navigation, button clicks, in-app feature use,
                    UI errors, attribution capture. The SDK auto-attaches
                    session/device/UA context for free.
  Server-side       payment events (webhooks), auth events (after JWT
                    issued), enrollment events (after DB write), admin
                    actions. Use @sheepit-ai/server.

Don't double-track. \`payment_succeeded\` belongs server-side (the webhook
is authoritative); a client-side counterpart will diverge from the
provider's truth and skew revenue dashboards.

## Idempotency for server events

Server-side track calls have at-least-once delivery. Use a stable
\`request_id\` property derived from the upstream event id (Stripe event
id, Resend message id) so dashboards can dedupe.`,

  flag_patterns: `# Flag + experiment patterns

Sheepit unifies feature flags, rollouts, and experiments under a single
"Flag" primitive. Evaluation order: kill-switch → rules → experiment →
rollout → default. Per-user variant assignments are deterministic.

## Read flags at the BOUNDARY, not deep in render

  React (good):
    const showNew = useFlag('new_pricing_v2', false);
    if (showNew) return <NewPricingPage />;
    return <OldPricingPage />;

  React (bad):
    function PriceLabel() {
      const flag = useFlag('round_prices', false);  // re-evaluates every render
      ...
    }

Read at the layout / page boundary; pass results down as props. Each
\`useFlag\` call is cheap (memoized) but readability suffers when flags
proliferate inside components.

## Default values matter

  ✓  useFlag('show_dashboard_link', false)    explicit safe default
  ✗  useFlag('show_dashboard_link')           no fallback if SDK hasn't loaded

The default fires when:
  • SDK hasn't initialized yet (first paint of an SSR'd page)
  • Network is offline / SDK never loaded
  • Flag doesn't exist in the dashboard (typo)

Pick a default that means "behavior the user has today" — usually
\`false\` for new features, \`true\` for kill-switches.

## Naming flags

  snake_case, present tense:
    show_dashboard_link, enable_new_checkout, kill_legacy_payments
  prefix with \`enable_\` or \`show_\` for boolean toggles
  prefix with \`kill_\` for kill-switches

Avoid version numbers in the name (\`pricing_v2\` becomes stale once
\`pricing_v3\` ships). Prefer date-bound experiments (\`pricing_october\`)
or feature-bound names (\`pricing_with_seats\`).

## Codegen: type-safe flag constants

Run \`npx @sheepit-ai/cli codegen\`. Generates:
  - TypeScript:  \`src/generated/flags.ts\` exports a \`Flags\` const keyed
                 by flag key (the default output)
  - Swift:       a \`Flag\` enum, only if you set \`codegen.outputs.swift\`
                 in \`sheepit.config.json\`

Then:
    import { Flags } from './generated/flags';
    const enabled = useFlag(Flags.show_new_pricing, false);

A typo'd flag key won't compile. Re-run codegen any time you create or
rename a flag in the dashboard.

## Experiments

Same primitive, different evaluation. Variants assigned deterministically
by user_id (or anonymous_id pre-login). Use \`useExperiment\`:

    const { variant, payload } = useExperiment('hero_h1_copy_v1');
    return <h1>{payload?.headline ?? 'Default headline'}</h1>;

Variant assignments are stable for the lifetime of the experiment per
user, even if you toggle the flag.

An experiment only decides a flag's value once it is bound to that flag with
\`experiment_flag_bind\` (one value per variant); read the outcome with
\`experiment_results\`.

An experiment metric can use \`metric_type: 'share_above'\` with \`aggregation_field\` and a numeric \`threshold\`: the share of members in each arm whose per-window SUM of the field is strictly greater than the threshold (see \`experiment_create\`). Size an experiment with \`experiment_power\` (writes nothing). The plan fields on \`experiment_create\` / \`experiment_update\` (draft only) are \`analysis_method\` (\`sequential\`, the default on create, or \`fixed_horizon\`), \`target_end_date\`, \`target_n_per_arm\`, \`min_runtime_days\`, \`target_mde_relative\` and \`target_power\`. A percentile primary metric (p50, p75, p95, p99) needs \`analysis_method: 'fixed_horizon'\` (422 \`percentile_primary_requires_fixed_horizon\` otherwise), and a \`fixed_horizon\` experiment needs \`target_end_date\` and \`target_n_per_arm\` to start. Run it with \`experiment_start\` / \`experiment_pause\` / \`experiment_resume\`. End it with \`experiment_end\` (\`ship\` an arm, \`rollback\` to control, or \`stop\`); \`experiment_end_preview\` returns the consequences and a \`preview_hash\` without changing anything, and \`experiment_end\` reads the preview first and sends its hash (409 \`preview_stale\` when the state moved). \`experiment_guardrails_get\` / \`experiment_guardrails_set\` read and patch an experiment's guardrails: a value at least as strict as the project floor is applied, a looser one files an exception request and returns its \`request_id\` (a \`reason\` is required). \`guardrail_policy_get\` reads the project floor and \`guardrail_exception_list\` the request queue. There is no tool to approve, deny or change the floor; a human admin does that in the web app. If the API refuses a start or resume with 403 \`guardian_hold\` / \`human_admin_required\` (an experiment paused by a guardrail action, the guardian), the tool reports that refusal; the tools have no guardrail acknowledgement input. \`experiment_results\` states \`readout_state\`, and every \`provisional_verdict\` is labelled provisional (with \`readiness not met\` when \`readiness.preliminary\` is true).

## Rules: one audience, many flags

A Rule is one set of conditions plus a value for each of up to 100 flags.
"Turn these 15 flags on for the testers group" is ONE Rule:

  1. \`group_list\` → find the group key (or \`group_create\` + \`group_add_member\`
     with \`identified_user_id\` = the id the app passes to \`identify()\`).
  2. \`rule_create\` with
       conditions: [{ field: "user_group", op: "in", values: ["testers"] }]
       flags: [{ flag_key: "new_checkout", value: true }, …]
       requires_verified_identity: true   ← if your app verifies identity; without
                                            it any client can identify() as a tester

For one flag, enabled Rules are tried in \`sort_order\` (lowest first) and the
first match wins: kill-switch → Rules → experiment → rollout → default.
\`requires_verified_identity: true\` makes a Rule match only users whose identity
the server verified. \`rule_update\` with \`flags\` REPLACES the whole set; use
\`add_flags\` / \`remove_flags\` to change part of it. \`rule_list\` with a
\`flag_key\` answers "which Rules decide this flag". SDKs pick up a change on
their next config fetch.

## Why does this user get that value?

\`user_flags_explain { identified_user_id, environment, flag }\` evaluates
the user's bound devices (up to 10) in one environment and says, per flag,
the value, what decided it (kill switch, rule, experiment, rollout, default)
and why the other stages did not. \`identified_user_id\` is the id your app
passes to \`identify(userId:)\`. A user with no bound device gets what a newly
identified device would get. It is read-only: no exposures, no flag metering, no device writes.
Needs a secret key with \`end_users:read\` + \`config:read\`; a dev key gets 403.

${KILL_SWITCH_HELP_EN}`,

  self_host_install: `# Installing Sheepit on your own infrastructure (BYOC)

You run the platform; your data never leaves your network. ${BYOC_SERVICES.length} containers:
${BYOC_SERVICES.map((s) => `\`${s}\``).join(", ")} — \`migrate\` and \`backup\` share one image with
different entrypoints, \`proxy\` is Caddy, and \`backup\` starts by default alongside the
rest (no \`profiles:\` gate — it is not opt-in).

## Two ways to get the images

**Offline tar** — no registry, no \`docker login\`, no outbound internet.
It carries the base images too, **re-tagged rather than digest-pinned**, and
that difference is the whole reason the next block matters.

    docker load -i sheepit-images-<version>.tar
    # then in .env:
    SHEEPIT_REGISTRY=sheepit.local
    SHEEPIT_VERSION=<version>
    # and these two — NOT optional on an offline install:
    SHEEPIT_POSTGRES_IMAGE=sheepit.local/postgres:17.7-alpine
    SHEEPIT_REDIS_IMAGE=sheepit.local/redis:7.4-alpine

🔴 Leaving those two out fails in the way that is hardest to catch.
\`docker load\` **cannot** restore a \`name@sha256:\` reference — it restores
those images with no name at all — so Compose cannot resolve the
digest-pinned defaults and **pulls postgres and redis from Docker
Hub**. On a host with egress that still comes up green with every health
check passing, and you only discover it on a host with none — which is the
host that needed the tar. (This is exactly what the 0.1.0 pilot tar did.)
You also cannot \`docker tag\` anything TO a digest, which is why the tar
ships these re-tagged and these variables point Compose at those names.
On a **registry** install, leave both unset and keep the digest pins.
Since 0.6.0 the proxy ships as a \`sheepit-proxy\` image that loads under
\`SHEEPIT_REGISTRY\` like the other Sheepit images, so \`SHEEPIT_CADDY_IMAGE\` is gone;
a leftover line in \`.env\` is ignored. A release OLDER than 0.6.0 (a fresh
install of one, or a rollback to it) still reads it: for those add a third line,
\`SHEEPIT_CADDY_IMAGE=sheepit.local/caddy:2.10-alpine\`, or Compose pulls caddy
from Docker Hub exactly as described above.

Verify no base was pulled — this must print nothing:

    docker compose --env-file .env -f compose.byoc.yml up -d --wait 2>&1 | grep -i pulling

🔴 With the offline tar, do NOT run \`docker compose pull\` — nothing
resolves \`sheepit.local\` and the pull will fail confusingly.

**Registry** — the images live in a private registry (ECR); \`docker pull\`
answers \`denied\` until you authenticate, typically via \`docker login\`
against an identity Sheepit support has already granted pull access to.
🔴 As of this writing no versioned image has ever been published, so this
path cannot succeed yet regardless of credentials — **the offline tar is
the install path that works today.**

## The variables that must be set before anything starts

Compose interpolates these as \`\${VAR:?}\`, so an unset **or empty** value
halts the stack before a single container starts, naming the variable.
Nothing half-starts, and the stack you already had keeps running.

${BYOC_REQUIRED_ENV.map((v) => "    " + v).join("\n")}

🔴 Eight of the nine ship in \`.env.example\` as **empty fillable lines, not
absent keys**. \`SHEEPIT_PUBLIC_URL\` is the exception: it ships with a
real-looking placeholder (\`https://sheepit.example.com\`) so it SATISFIES
\`\${VAR:?}\` (an empty value fails loudly at \`up\`; an absent-looking one
would not need this note at all). \`example.com\` is DELIBERATELY an RFC 2606
reserved domain — the API now REFUSES TO BOOT on a domain that can never be
real (a reserved TLD — \`.invalid\`/\`.test\`/\`.example\` — or
\`example.com\`/\`.net\`/\`.org\`), naming the fix in the boot log, so leaving
this line unedited fails CLOSED instead of silently booting wrong. A 2026-09-09
pilot install hit exactly this class of bug with a different reserved value
(\`https://sheepit-pilot.internal.invalid\`) before the boot check existed. A
**loopback** value (\`localhost\`, \`127.0.0.1\`, \`[::1]\`) only WARNS —
evaluating on \`http://localhost:8080\` before you have DNS/TLS is a supported
topology (this image runs \`NODE_ENV=production\`, and browsers still treat
localhost as a secure context), so the stack boots but CORS will reject a
real frontend later. Any OTHER wrong-but-real-looking value (a typo'd real
domain, the wrong subdomain) also just warns — the check can't tell a real
customer domain from a wrong one, so those still need YOU to catch them. Set
it to your real public URL regardless of which of these applies. Tooling
that only rewrites non-empty lines leaves them empty, and the failure then
reads like a missing key rather than a blank one.

Generate secrets as hex, not base64 — several are URL-embedded and a
base64 secret breaks two of them — \`POSTGRES_PASSWORD\` and
\`POSTGRES_APP_PASSWORD\` both go into \`postgresql://…\` DSNs, where a \`/\`
terminates the password:

    openssl rand -hex 32

The API additionally refuses to boot without \`OAUTH_ENDUSER_CALLBACK_BASE\` —
but **do not set it yourself**. Compose derives it from \`SHEEPIT_PUBLIC_URL\`
as \`<public-url>/api\`, which is why \`.env.example\` leaves it commented out
rather than blank. It is required on every install regardless of whether you
use social login, so the fix for a boot failure naming it is to set
\`SHEEPIT_PUBLIC_URL\`, not to add the key yourself.

## Reaching the API once it is up

🔴 Caddy routes the API under \`/api/*\` and **strips the prefix**. Probing
\`http://host:8080/health\` returns **404 from the Next.js app**, which reads
exactly like a dead API. The real paths:

    /api/health                 liveness, public
    /api/health/operability     requires MONITORING_SCRAPE_TOKEN
    /api/v1/...                 the product API
    /api/auth/register          create the first account

## The SDK listener — one public hostname for your apps

The bundle also runs an **SDK-only listener**, on by default, published on
host port **8081** (\`SHEEPIT_SDK_PORT\`, \`[address:]port\`, host side only —
\`8081:8081\` is wrong). It serves just the routes the SDKs call (the list below), at bare \`/v1/...\` paths, and answers 404 to everything
else (dashboard, sign-in, \`/api/*\`, management routes). Browsers and phones
cannot reach a private install, so SDKs need **one public hostname** that
reaches this port through a load balancer that terminates TLS: no caching,
request bodies up to 1 MiB (except \`POST /v1/feedback/sdk\`, up to 3300 KiB: feedback can
carry three screenshots), health check on \`/_sheepit/proxy-health\`. Set
the SDK's \`apiUrl\` to that bare hostname, no \`/api\`. The listener accepts
publishable keys only: a secret key, a dev key or a dashboard session gets
\`403 PUB_KEY_REQUIRED\` there, so server SDKs keep the private \`/api\`
address. \`SHEEPIT_SDK_PUBLIC_URL\` records the hostname so
the dashboard (Install, SDK access) can show it; it does not configure Caddy.
To check a front, call
\`/v1/ingest/capabilities?diagnostics=1\` with a publishable key: the
\`request\` block says whether a cookie arrived and whether one reached the
API. With \`SHEEPIT_SDK_DIAGNOSTICS=on\` it also shows the client IP the API
resolved and the \`X-Forwarded-For\` entries that reached 8081, private ones
masked. Turn that on only while proving a front: the key is public.
\`sheepit doctor --url <front URL> --publishable-key <lp_pub_…>\` (the CLI)
runs the whole check list through the front, including a gzipped batch that
the API validates without storing, and exits non-zero on a failure. \`SHEEPIT_SDK_CONFIG_STREAM=on\` (default \`off\`) also serves \`GET /v1/config/stream\` there, so the native SDKs hear about a flag change at once instead of at their next poll (300 s). Off, that path is a 404 and config stays correct, only later. Each device then holds a connection open: the front must not buffer responses and must keep an idle connection longer than 20 s (the API sends a keep-alive frame every 20 s).${SELF_HOST_SDK_PATHS.en}

\`SHEEPIT_SDK_FRONT\` says what sits in front of 8081, which decides whose
\`X-Forwarded-For\` the listener believes:

- \`none\` (default) — the peer is the client. Right for direct exposure, an
  NLB with client-IP preservation on, or callers on a VPN.
- \`load-balancer\` — an ALB in append mode. It trusts every private
  address, not just the ALB. 🔴 Only if an ALB is in front AND the security
  group on 8081 admits nothing else. A host firewall (\`ufw\`, \`firewalld\`)
  does not count: Docker's DNAT rule runs ahead of it. Behind NAT, a
  Kubernetes ingress or a service mesh, internet clients also arrive from a
  private address — keep \`none\` there.
- \`custom\` — trust exactly the CIDRs in \`SDK_TRUSTED_PROXIES\`.
- \`cloudfront\` — protected VPC origin → internal ALB → 8081, exact ALB peers
  in \`SDK_TRUSTED_PROXIES\`, and the bundled README CloudFront recipe.

🔴 Under \`-f compose.tls.yml\` the overlay pins \`SHEEPIT_SDK_FRONT=none\`,
overriding \`.env\`, and does not publish 8081. SDKs then reach the listener
over HTTPS on 443: set \`SDK_SITE_ADDRESS\` to a second hostname that
resolves to this host (Caddy issues its certificate like \`SITE_ADDRESS\`'s),
or point SDKs at \`https://<SITE_ADDRESS>/api\`.

## Verify it actually works, not just that it serves

A green health check is not evidence of a working install. Post a real
event through a real publishable key and assert the row landed. See the
\`self_host_troubleshoot\` topic for why this specific check matters.

Full runbook: \`README.md\` in the install bundle.
`,

  self_host_operate: `# Operating a self-hosted Sheepit install

## Registration is open until you close it

A fresh install accepts signups from anyone who can reach it — the
default, on both topologies, because the bundle seeds no admin user and a
closed default would lock the operator out of their own first boot. The
first account is **not** automatically an administrator. \`SHEEPIT_SIGNUP\`
(\`open\` | \`invite\` | \`closed\`) is the knob; under \`invite\`,
\`SHEEPIT_SIGNUP_ALLOWLIST\` (addresses or \`@domain\` suffixes) decides who
gets in. Decide the policy before exposing the origin.

## Redis holds data, not just cache

Redis carries the ingest stream, not merely a cache. **An LRU eviction
policy is silent event loss.** On managed Redis, set the eviction policy
to \`noeviction\` and alarm on memory. Losing Redis loses in-flight events.

## Events outside the storable window are rejected, not silently dropped

The window is **the set of days \`events_raw\` actually has a partition
for** — read from the catalog at accept time, not computed from a fixed
number. An event dated outside it is reported in the batch response's
\`rejected[]\` with a named reason and is **never counted as accepted** — it
does not consume your \`202\`.

That set grows with uptime, which is why there is no single number:

- **Each daily tick creates** partitions for 30 days back and 29 ahead.
- **Retention decides how long they survive** (90 days by default,
  30..1095, per-table). Old partitions are only removed when retention
  drops them.

So a **fresh** install reaches about 30 days back, while an install that
has been running reaches back to its retention edge — a 60-day backfill is
genuinely storable there. Lowering retention narrows the window; raising
it lets the window keep growing, but does **not** retroactively recreate
partitions for days already dropped or never created.

Practical consequence: if you need to import history deeper than the
window your install currently covers — most likely on a brand-new install
— that is not something an environment variable fixes after the fact. Plan
it before go-live, or ask us.

## The dead-letter queue is a holding pen, not a recovery path

A message that fails repeatedly is routed to a DLQ instead of retrying
forever. Ingest keeps flowing and a subset of events is simply missing.
**Watch \`dlq_depth\`** — it is the only thing that reports this. Draining
is a deliberate operator action; inspect before replaying, because a
message that failed structurally will fail again.

## Multiple API replicas are fine — the stream consumer name is per-container

Each replica's consumer name is \`<prefix>_<hostname>_<pid>\`, and the
container's hostname (not the process id alone) makes it unique under
Docker — every replica gets its own pending-entries list rather than
sharing one. Run as many API replicas as you need for HA.

## Operability endpoints are token-gated

\`/api/health/operability\` and \`/api/health/prometheus\` require
\`MONITORING_SCRAPE_TOKEN\` as a bearer token. They expose scheduler names,
stream and DLQ depths, and consumer counters — useful to your monitoring,
not to anonymous callers.

## Backups

The bundle ships a backup container as a convenience. If your platform
already provides audited, key-rotated backups, prefer it — and know that
restore requires bringing up **only** Postgres first, into an empty
database. Starting the migrator first bootstraps a schema and the restore
then refuses it.

## Retention

Per-table, bounded 30..1095 days, default 90 (\`SHEEPIT_RETENTION_DAYS\`,
or per-table with e.g. \`SHEEPIT_RETENTION_DAYS_EVENTS_RAW\`). This is also
the far edge of the storable window from the section above — lowering it
lowers how far back a backfill can reach before ingest rejects it. The two
settings are one decision.

## Feedback stays on the install

\`feedback_submit\`, the CLI's \`sheepit feedback\` and the dashboard widget all
store into the caller's own project in this database; nothing is sent to the
vendor. Install admins read it in **Admin → Feedback**; a project admin who is
not an install admin reads it with \`feedback_list\` or \`GET /v1/feedback\`.
An anonymous submit is refused (401) — there is no shared inbox to put it in.
`,

  self_host_aws: `# Running Sheepit in your AWS account

## The two shapes, and why they are not equivalent

**Compose on one EC2** — bundled Postgres and Redis containers. Fine for
a pilot or sandbox. The database owner is a superuser.

**ECS + managed data stores** — the production shape. Managed Postgres
(RDS-class), managed Redis (ElastiCache-class), internal load balancer,
TLS terminating there.

🔴 **These take different database bootstrap paths, and a passing compose
test is not evidence for the managed one.** On bundled Postgres the owner
is a superuser, so bootstrap keeps \`FORCE ROW LEVEL SECURITY\`. On managed
Postgres there is no superuser and \`BYPASSRLS\` is unobtainable — the
master role is deliberately not one — so bootstrap takes a **NO FORCE**
variant instead. Tenant isolation is byte-identical either way; the
mechanism differs because the platform forces it.

Consequence: validate the managed path against a managed instance. Do not
infer it from a green compose run.

## Architecture constraints that bite

**x86_64.** Build every image \`--platform linux/amd64\`. An arm64 image
built on Apple silicon loads fine on an x86 host and dies at
\`docker compose up\` with \`exec format error\` — after the artifact has
been built, shipped, and an operator is at the keyboard.

**Your WAF will inspect ingest and auth paths.** Write the rules against
\`POST /api/v1/ingest\` and \`/api/auth/*\` — **the pre-strip paths**. Your WAF
sits in FRONT of Caddy, and Caddy is what strips \`/api\`; rules written
against \`/v1/ingest\` or \`/auth/*\` match nothing and silently protect
nothing. Ingest carries gzipped batches and auth carries credentials —
both are shapes a tightening ruleset tends to break. Test them behind the
WAF, not in front of it.

**TLS at the load balancer.** Set \`SHEEPIT_PUBLIC_URL\` to the public
origin. Client IPs and rate limits depend on \`TRUST_PROXY_HOPS\` and
\`TRUSTED_PROXIES\` together — read the next block before touching
either; "the number of proxies in front" is the right value for only one
of the topologies below.

🔴 **\`TRUST_PROXY_HOPS\` alone is not enough, and raising it alone is
worse than leaving it.** Caddy itself ignores \`X-Forwarded-*\` from any
peer not in \`trusted_proxies\` (its own anti-spoofing default since
2.5); the bundled Caddyfile exposes that as \`TRUSTED_PROXIES\`, unset ⇒
\`private_ranges\`.

🔴 **The rule that binds them: never raise \`TRUST_PROXY_HOPS\` above 1
without FIRST narrowing \`TRUSTED_PROXIES\` to the load balancer's own
CIDR.** Under \`private_ranges\` a client-supplied \`X-Forwarded-For\`
entry survives Caddy, so peeling two entries off a chain that genuinely
has one lands on exactly that forged entry — a wrong client IP becomes
an ATTACKER-CHOSEN one. \`.env.example\` ships \`TRUST_PROXY_HOPS=1\`
with \`TRUSTED_PROXIES\` commented out: wrong-but-unforgeable
everywhere, attacker-chosen nowhere. Three cases:

- **L7 that appends — an ALB in its default
  \`routing.http.xff_header_processing.mode=append\`, or CloudFront:**
  set \`TRUSTED_PROXIES\` to the load balancer's own CIDR, whatever that
  actually is, AND \`TRUST_PROXY_HOPS=2\`. One step, both lines, in that
  order. Leave the shipped defaults and \`request.ip\` resolves to the
  load balancer's own address — one IP for every user, so every per-IP
  limiter collapses into one bucket. That is the annoying failure, not
  the exploitable one. 🔴 Verify the two lines landed with a curl
  THROUGH the load balancer (below), not with
  \`GET /health/operability\` — on an internal-only install
  \`request.ip\` is an RFC1918 load-balancer ENI before the fix and an
  RFC1918 client after, and both report the same
  \`resolved_client_ip_is_private\`. Also note the two lines fix the API
  tier only: \`/api/contact\` and \`/api/log-boot-error\` are served by
  the web tier, which carries a fixed one-hop constant, so they stay
  collapsed onto the load balancer's address. CloudFront's origin-facing addresses are public
  and outside \`private_ranges\` entirely, so the default covers nothing
  there.
- 🔴 **NLB with \`preserve_client_ip.enabled=true\` on the target
  group:** set \`TRUSTED_PROXIES=\` (EMPTY) and \`TRUST_PROXY_HOPS=1\`.
  The peer Caddy sees IS the real client, and an L4 front forwards the
  client's own \`X-Forwarded-For\` verbatim. Caddy keys trust on the
  PEER, so with a public client \`private_ranges\` changes nothing —
  but on an INTERNAL NLB the preserved client address is itself RFC1918
  and inside \`private_ranges\`, and Caddy then believes the
  \`X-Forwarded-For\` that client sent. Empty is correct either way.
  Check the attribute: it defaults to DISABLED on an \`ip\`-type target
  group with protocol TCP or TLS (the ECS \`awsvpc\` / Fargate shape).
- 🔴 **No safe configuration — an L4 front with
  \`preserve_client_ip.enabled=false\`, or an ALB in
  \`routing.http.xff_header_processing.mode=preserve\` or \`remove\`.**
  An ALB is layer 7 and ALWAYS terminates the connection, so its
  target's peer is always the ALB's ENI; \`preserve_client_ip.enabled\`
  is an NLB target-group attribute and does not exist for an ALB.
  \`preserve\` forwards the client's \`X-Forwarded-For\` as received
  WITHOUT appending the address the ALB saw, so the only client address
  present is one the client wrote. If you are stuck here:
  \`TRUSTED_PROXIES=\` empty and \`TRUST_PROXY_HOPS=1\` — \`request.ip\`
  is then the load balancer's ENI, wrong but unforgeable; \`2\` gives
  you whatever the client typed. The fix is a change to the FRONT: the
  ALB's default \`append\` mode, an L7 ALB in front,
  \`preserve_client_ip.enabled\`, or Proxy Protocol v2 (which this
  bundle does not ship).

🔴 **Option (b) — Caddy terminating TLS itself on an INTERNAL-ONLY
install — needs \`TRUSTED_PROXIES=\` (empty) too.** On an
internet-facing (b) install Caddy's peer is the browser at a public
address outside \`private_ranges\`, so the default trusts nothing and
changes nothing. Behind a VPN or a private load balancer — the shape
most self-hosted installs actually run — every user's address is inside
\`private_ranges\`, so the default makes EVERY user a trusted proxy:
Caddy believes the \`X-Forwarded-For\`, \`X-Forwarded-Proto\` and
\`X-Forwarded-Host\` each user sends. At \`TRUST_PROXY_HOPS=1\` a forged
XFF does not yet reach \`request.ip\` (Caddy appends its own peer last),
but the proto/host headers are corrupted at once and \`2\` would make the
client IP forgeable too. \`TRUST_PROXY_HOPS\` stays 1 there.

🔴 **Never set \`TRUSTED_PROXIES=0.0.0.0/0\` (or \`::/0\`)** — that
trusts every caller on the internet and makes \`X-Forwarded-For\` fully
attacker-controlled. \`private_ranges\` is a convenience for a first
install, not a security boundary: it trusts every instance in the VPC
that can route to the published port. Restrict that with a security
group.

Verify with \`/api/internal/diagnostics/echo-ip\` **through** the load
balancer, not from the host itself — a loopback curl is trusted either
way and proves nothing. Then check the negative case too: send a made-up
\`X-Forwarded-For: 6.6.6.6\` and make sure it does NOT come back as
\`request_ip\`. \`GET /health/operability\` carries the standing verdict
in its \`proxy_forwarding\` field.

🔴 A flagged verdict there is not always a misconfiguration: an NLB
install flags \`possible_l4_termination\` by construction (TLS
terminated upstream, so \`x-forwarded-proto\` reads \`http\`), and an
internal-only install has genuinely RFC1918 client addresses, reported
as \`resolved_client_ip_is_private\` at LOW confidence.
\`client_ip_stripped\` (high confidence) is the one that always means
something is broken.

🔴 **Never point the web app's API URL at a different origin than the web
app itself.** Cross-origin refresh cookies are silently dropped even when
both sides share a registrable domain. Same origin, path-routed — which
is what the bundled Caddy config does.

**ElastiCache:** \`noeviction\`. See the \`self_host_operate\` topic.

**Egress:** if the VPC cannot reach Docker Hub, use the offline image tar
— it carries the base images too, so the install needs no internet at all.

## Registry

Cross-account pulls need a **repository** policy on the registry side as
well as IAM on the pulling side. 🔴 But before debugging IAM: **no
versioned image has ever been published** to that registry, so \`denied\`
today is at least as likely to mean there is nothing there to pull as it
is to mean a missing policy. Check with Sheepit support which is true for
your install before spending time on the IAM side. Many platform teams
mirror into their own registry regardless. The offline image tar sidesteps
this entirely and is the path that works today.
`,

  self_host_troubleshoot: `# Self-host troubleshooting — signatures, not causes

Diagnose from the symptom you actually see.

## \`docker compose up\` exits immediately naming a variable

That variable is unset **or empty** in \`.env\`. Compose refuses to
interpolate and stops before any container starts. Clean failure, nothing
half-upgraded. See \`self_host_install\` for the full required list.

## \`exec format error\` on startup

An arm64 image on an x86 host. Rebuild with \`--platform linux/amd64\`.
🔴 If you rebuild on Apple silicon, delete the pinned base images first —
\`docker pull --platform\` short-circuits on a digest already in the local
store and silently keeps the arm64 one. The positive tell that you got it
right: compose **warns** that the image platform does not match the host.

## \`/health\` returns 404

You are hitting the web app. The API is under \`/api/*\`, prefix-stripped.
Try \`/api/health\`.

## Everything is healthy but no data appears

The likeliest cause is **not** a broken integration.

- **Health checks do not reflect the stream consumers.** They hold their
  own connections. The API serves traffic — and reports \`redis: ok\` —
  before consumers attach, seconds ahead on a fresh boot. Events posted in
  that window are **delayed, not lost**: the consumer group is created at
  \`0\`, so once it attaches it replays everything already on the stream
  from the start. Post an event, give it a few seconds, and assert the
  row; if it genuinely never lands, check the direct signatures below.
- **Events outside the storable window** are rejected at accept time —
  they land in the batch response's \`rejected[]\` with a named reason and
  never count toward \`accepted\`. See \`self_host_operate\` for the window.
- **Direct signature**, if you can see Postgres errors:
  \`23514 no partition of relation "events_raw" found for row\`.

## A flag change does not take effect immediately

Expected, not a bug, and it has two independent parts — check the SDK
you're actually using before assuming the number below. On the API: an
in-memory L1 cache (30s TTL) plus a Redis L2 (60s), so a flip can take up
to ~90s to leave the API. On the client: the browser SDK's own poll
interval on top of that — \`configRefreshInterval\` in your installed \`@sheepit-ai/sdk-js\`, 5 minutes by default and
independently configurable per install. The dashboard shows the new value
**immediately**; the ETag moves while the served value may still lag both
layers.

## Every SDK event shows the same IP

Wrong knob to reach for: \`TRUST_PROXY_HOPS\` governs dashboard traffic only.
SDK traffic comes in through the SDK listener on 8081, which resolves the
client itself and is steered by \`SHEEPIT_SDK_FRONT\`. Under the default
\`none\`, an ALB in front makes every SDK user the ALB's address. Only after locking 8081 to that ALB: for a direct ALB appending XFF, use \`SHEEPIT_SDK_FRONT=load-balancer\`; for CloudFront through a protected ALB, use \`SHEEPIT_SDK_FRONT=cloudfront\` with exact ALB peers in \`SDK_TRUSTED_PROXIES\` and the bundled README CloudFront recipe. If callers reach 8081 directly or over a VPN, change nothing; caller-sent headers do not establish trust.
An NLB with client-IP preservation **off** cannot be
fixed by any setting: turn preservation on, or use an ALB.

\`GET /api/health/operability\` (needs \`MONITORING_SCRAPE_TOKEN\`) reports the
worst verdict since the API started in \`proxy_forwarding_sdk_listener\`
(null until the first request through 8081), with a \`remedy\` in \`.env\`
terms. It is separate from the dashboard's \`proxy_forwarding\`. Outcomes:

- \`sdk_listener_ok\` — nothing to change.
- \`sdk_listener_untrusted_forwarder\` — a private peer sent
  \`X-Forwarded-For\` and is not trusted. If nothing sits in front, a host on
  your network sent it: change nothing.
- \`sdk_listener_cdn_front\` — CloudFront or Cloudflare directly in front;
  direct CDN to 8081 is unsupported; CloudFront through a protected ALB needs \`cloudfront\` mode and the README CloudFront recipe.
- \`sdk_listener_unknown_shape\` — your \`Caddyfile\` is older or newer than
  the API; replace it with this release's, carrying your edits across.
- \`sdk_listener_private_peer\` — every caller is recorded as one private
  address: expected over a VPN, wrong for a load balancer under \`none\`.
- \`sdk_listener_front_sent_no_address\` — \`load-balancer\`/\`custom\` is set
  but the trusted peer sent no \`X-Forwarded-For\`: a host reaching 8081
  around the load balancer (lock 8081 to the load balancer), an NLB, or an
  ALB not in append mode. An NLB adds no header at all: set
  \`SHEEPIT_SDK_FRONT=none\`.
- \`sdk_listener_client_sent_xff\` — a public caller sent its own header and
  it was ignored. Correct, not flagged.
- \`sdk_listener_direct_no_xff\` — the API's own public SDK port
  (\`SHEEPIT_SDK_PUBLIC_PORT\`) got a request with no \`X-Forwarded-For\`. If
  the port is deliberately exposed directly, change nothing; otherwise (an
  NLB) put an ALB in front. The ALB health probe does not raise it.
- \`sdk_listener_direct_front_is_client\` — public SDK port: every caller is
  recorded as the TCP peer. Only if an ALB that appends
  \`X-Forwarded-For\` is in front and nothing else reaches the port, raise
  \`TRUST_PROXY_HOPS\` (one ALB = 1).
- \`sdk_listener_direct_chain_short\` — public SDK port: fewer
  \`X-Forwarded-For\` entries than \`TRUST_PROXY_HOPS\`; lower it.
- \`sdk_listener_direct_public_peer\` — public SDK port: the TCP peer is a
  public address, so no ALB is in front. At \`TRUST_PROXY_HOPS=0\` it is
  raised only when the peer sent \`X-Forwarded-For\` (change nothing for
  deliberate direct exposure); otherwise callers can choose their own
  address, so put an ALB in front.

## Port 8081 is already in use

\`docker compose up\` fails to bind the SDK listener's host port. Pick
another host port with \`SHEEPIT_SDK_PORT=8082\` (host side only, and point
the load balancer's target group at it). Loopback (\`127.0.0.1:8081\`) does
not fix a clash — another process on \`0.0.0.0:8081\` still holds it — but
is the right setting when you do not use the listener at all. Not
applicable under \`compose.tls.yml\`, which does not publish 8081.

## Login works, then the session drops

Almost always a cross-origin cookie. The web app and the API must share
an origin — see \`self_host_aws\`.

## Restore refuses the dump

Bring up **only** Postgres, into an empty database. If the migrator starts
first it bootstraps a schema and the restore then refuses it.

## Reporting something that is not here

Use \`feedback_submit\`. 🔴 It posts to the API this MCP server is pointed
at — if that is your own install, it lands in **your** database, in the key's
project, and never leaves the install. Your admins read it in **Admin →
Feedback** or with \`feedback_list\`. To reach the vendor, use a hosted
account: \`SHEEPIT_API_URL\` = \`https://api.sheepit.ai\` with that account's key.
There is no default: \`SHEEPIT_API_KEY\` without \`SHEEPIT_API_URL\` is an
error, so your install's key is never sent to us by omission.
`,

  debugging_with_sheepit: `# Debugging with Sheepit

Sheepit instruments your app — that means Sheepit is also your post-hoc
debugger when something goes wrong in prod. Three primary tools:

## insights_query — ad-hoc analytics

The LLM power tool. Any timeseries / breakdown the user asks for.
"Did signups dip yesterday?" / "Errors per hour by version?" /
"Where do US users land?".

  Tool:  insights_query
  Power: filter on event_properties.* + event_context.* (depth ≤ 5)
  Kinds: timeseries, numeric_property, ratio, compare, funnel, retention — see \`sheepit_help { topic: "insights" }\`

## user_flags_explain — what was this user served, and why

"Why did user X see the old checkout?" Call \`user_flags_explain\` with the
app's user id and an environment (optionally \`flag\`): it shows each bound
device's value, deciding source and skipped stages. Read-only, nothing metered.

## ChangeEvent timeline — what shipped before things broke

Every flag / rule / rollout / experiment / release / campaign mutation
writes a \`ChangeEvent\` row. \`GET /v1/changes\` (cursor paginated) +
\`/v1/changes/:id\`. Filter by entity_type / entity_id / time range.

Use case: a regression appeared at 14:32; pull \`/v1/changes\` for the
hour before that to see exactly which flag flip / rollout step / release
deploy correlates. Often instant root-cause.

## Audit log — who did what

\`/v1/admin/audit/events\` (admin-gated) shows every authenticated mutation.
Filter by actor / action / resource_type. Use this when the change
wasn't a release deploy but a config change made by a teammate or admin.

## Releases + health

\`Release\` rows are created explicitly — from CI with
\`sheepit releases create\`, or \`POST /v1/releases\` — one per platform
(\`all\` is refused). A GitHub push never creates one: the integration
records commits only. Events are attributed to a release by matching
\`appVersion\` (and build number) on ingest. Each Release accrues:
  - crash-free rate
  - error rate
  - p50 / p99 latency
  - rolling 30-min health snapshots (every 5 min)

\`/v1/releases/:id/health\` returns the latest snapshot. The Errors &
Health template visualizes this per-release.

## Auto-pause + change regression

If a rolling-out release goes critical with ≥50 sessions, the
snapshotter auto-pauses the rollout and writes \`$release_regression\` /
\`$change_regression\` to events_raw. Watch for those event names in
insights_query — they're early-warning system, not normal operations.

## $error events — uncaught failures

\`@sheepit-ai/sdk-js\` BrowserErrorCapture installs window.onerror +
unhandledrejection. \`@sheepit-ai/server\` does the same for Node. Every
crash / uncaught fires \`$error\` with stack + url + version. Query
recently:

    \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "hour",
    "range": { "kind": "relative", "last": "today" },
    "breakdownProperty": "event_properties.message",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

If a single error message dominates, that's the regression.`,

  credentials: `# Credentials

The MCP server reads \`~/.sheepit/credentials.json\`, populated by:

  sheepit login --device --no-input

An OAuth device-code login against \`api.sheepit.ai\`: it prints a URL and a code for
a person to approve in any browser, and opens nothing here. The same credentials
file feeds the CLI AND the MCP server, so one login authenticates both surfaces.

## Per-call profile selection

\`credentials.json\` can hold N named profiles. Set \`SHEEPIT_PROFILE=<name>\`
(env var) before launching the MCP to pick one. Default profile is the most
recently used.

## Key source stamping

The OAuth flow mints \`lp_sec_*\` keys stamped \`source = "mcp"\` on the Sheepit
side, so any side effect (campaign registered, flag changed, widget written)
is auditable to the MCP origin via \`api_keys.source\` + the AuditLog table.

## Which environment a key reads

A \`sheepit login\` key belongs to one project, and its own environment is
**Production**: the default when nothing else names one. Nothing is chosen at
login, and the key is never limited to Production. Which environment a call
acts on, first match wins:

1. the call's own \`environment\` (a slug) or \`environment_id\`;
2. the global default saved with \`environment_use\` (or \`sheepit env use\` in a
   terminal; it is the same setting, so the CLI and the MCP share it);
3. the key's own environment (Production), when you send nothing.

The saved default is honoured by \`insights_query\`, \`release_list\`,
\`release_regressions\`, \`rule_list\`, \`user_flags_explain\` and \`experiment_create\` (where it satisfies
the required environment). \`release_health\`, \`rule_create\`, \`rule_update\` and
\`campaign_create\` ignore it: they use an environment only when the call names
one, and without one \`release_health\` covers every environment and the writes
apply to every environment. Call \`environment_list\` to see the environments
(id, name, slug), the key's default and the one calls resolve to now, then pass
a slug as \`environment\`. Slugs differ per project (new projects get \`dev\` /
\`stg\` / \`prd\`), so read them from the list. Every result says which
environment it read. \`environment_use\` with \`clear: true\` (or
\`sheepit env clear\`) drops the saved default.

## Replacing creds

If the user's keys leak: a project admin revokes it in the dashboard (Settings →
API Keys; no API key can revoke keys). If it is the project's only secret key,
create a replacement first (the last one cannot be revoked). Then run
\`sheepit login --device --no-input\` again to mint a new one. A saved default environment survives the new login.`,
};

export const QUICKSTART_BODY_EN: Record<(typeof QUICKSTART_RECIPES)[number], string> = {
  measure_a_campaign: `# Recipe: measure a campaign you send from your own tools

Sheepit does not send. You send from your own email / ads / push tool; Sheepit
measures what arrives. Steps:

  1. \`campaign_list\` — check whether the campaign key already exists.
  2. Register it (sends nothing) with \`campaign_create\`:

\`\`\`json
{
  "key": "fall_promo",
  "name": "Fall promo",
  "goal": "Sign-ups from the fall email",
  "success_metric": { "event_name": "signup_completed" }
}
\`\`\`

  3. In your own tool, tag EVERY link with \`utm_campaign=fall_promo\` (plus
     \`utm_source\` / \`utm_medium\`). The SDK records UTMs at session start into
     \`event_context.attribution\`.
  4. After traffic arrives, count converters with \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "signup_completed",
    "filters": [
      { "field": "event_context.attribution.utm_campaign", "op": "eq", "value": "fall_promo" }
    ],
    "interval": "total",
    "completeDaysOnly": true,
    "range": { "kind": "relative", "last": "30d" },
    "aggregation": { "kind": "count_distinct", "field": "subject" }
  }
}
\`\`\`

     To compare campaigns, drop the filter and set
     \`query.breakdownProperty: "event_context.attribution.utm_campaign"\`.
  5. Optional: \`campaign_results\` for the stored aggregate, or \`dashboard_create\`
     to keep the readout.

## Name the method

This is **observational**: it counts sessions tagged with the key and the
conversions in those same sessions. It is not incrementality or lift; that needs
a powered randomized holdout. A conversion in a later, untagged session is not
credited. \`completeDaysOnly: true\` keeps today's partial day out of the total
and out of any comparison. On a BYOC install older than 0.4, \`interval: "total"\`
and \`count_distinct: "subject"\` are refused (400); ask the operator to upgrade.
This is converting-session attribution. Queries over the device's first-touch
snapshot (\`event_context.first_touch\`, its first non-direct session) use a
different method, so the two will not match.`,

  create_dashboard: `# Recipe: create a dashboard from a template

## Discover

  1. \`dashboard_template_list\` — surface the available blueprints to the user
  2. \`dashboard_template_get\` with \`template_id\` = the picked id — get the widget specs

\`dashboard_template_get\`:

\`\`\`json
{ "template_id": "friction" }
\`\`\`

## Materialize

  3. \`dashboard_create\`:

\`\`\`json
{
  "name": "<custom>",
  "description": "..."
}
\`\`\`
  4. For each widget in the template, call \`widget_create\`. A template
     widget is NOT a valid payload as-is — build each call like this:
       - \`dashboard_id\` — the id \`dashboard_create\` returned.
       - \`type\` — template widgets omit it. Use the widget's \`query.kind\`
         (\`"timeseries"\` for every current template widget).
       - \`name\` — required, 1–120 chars. Some template widgets have
         \`name: ""\`; give those a name, e.g. \`"<event> by <breakdownProperty>"\`.
       - \`query\`, \`viz\`, \`position\` — copy unchanged.
     Example (the first widget of the \`device-breakdown\` template):

     \`widget_create\`:

\`\`\`json
{
  "dashboard_id": "<dashboard id from step 3>",
  "type": "timeseries",
  "name": "Sessions by OS name",
  "query": {
    "kind": "timeseries",
    "event": "$session_start",
    "filters": [],
    "interval": "day",
    "range": { "kind": "relative", "last": "30d" },
    "aggregation": { "kind": "count_distinct", "field": "subject" },
    "breakdownProperty": "os_name"
  },
  "viz": { "kind": "timeseries", "chartType": "bar" },
  "position": { "x": 0, "y": 0, "w": 6, "h": 3 }
}
\`\`\`

     Or do steps 3+4 in one atomic \`dashboard_materialize\` call: its
     \`widgets[]\` take the same \`type\` / \`name\` / \`query\` / \`viz\` /
     \`position\` shape (no \`dashboard_id\`).

## Customize

  5. \`widget_update\` to change the query / viz / breakdown
  6. \`widget_delete\` to drop ones that aren't relevant

## From scratch

  Skip 1+2; start at \`dashboard_create\` and add widgets via \`insights_query\`
  to validate the query first, then \`widget_create\` to persist it.`,

  analyze_signups: `# Recipe: investigate a signup dip

## Surface the dip

  1. \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "signup_completed",
    "interval": "day",
    "range": { "kind": "relative", "last": "30d" },
    "aggregation": { "kind": "count" }
  }
}
\`\`\`
  2. Read the daily counts back to the user. Identify the drop date.

## Break down by source

  3. \`insights_query\` again with \`query.breakdownProperty\` set to:
     "event_context.attribution.utm_source"  → did one source dry up?
     "event_context.attribution.landing_page" → did a campaign change?
     "event_properties.signup_method"        → did Google OAuth break?

## Cross-reference with errors

  4. \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "hour",
    "range": { "kind": "relative", "last": "7d" },
    "breakdownProperty": "event_properties.message",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`
     If a route started 500'ing the day signups dipped, that's the cause.

## Cross-reference with releases

  5. Compare the dip-start timestamp with the latest \`Release\` row's
     \`createdAt\` — if a deploy happened within an hour of the dip, look at
     the diff.

## Persist the answer

  6. If the dip is real, record it for the project's admins, who read it
     with \`feedback_list\` — \`feedback_submit\`:

\`\`\`json
{
  "type": "bug",
  "message": "<what you found>"
}
\`\`\``,

  ship_feedback: `# Recipe: capture pain points inline

  1. \`feedback_submit\`:

\`\`\`json
{
  "type": "bug",
  "message": "<the user's words; quote them when possible>"
}
\`\`\`
     \`type\` is one of \`"bug"\` | \`"feature"\` | \`"general"\`.

The MCP auto-stamps \`metadata.source = "mcp"\` + version info. Returns
\`{ id, created_at }\` on success.

  2. A project admin reviews the queue with \`feedback_list\` and opens one
     with \`feedback_get\` (non-admins get 403).

When to call without being asked:
  • User says "this is confusing" / "I expected X but got Y"
  • A tool error message is unhelpful
  • The user had to ask you a question that ANY future user will also ask

When NOT to call:
  • User asked a question and got an answer — that's a happy path
  • The friction is upstream of Sheepit (npm / network / their config)`,

  instrument_signup_funnel: `# Recipe: instrument the signup funnel

Goal: track every signup end-to-end, then build a custom signup chart.

## Step 1 — confirm canonical names

  \`event_catalog_canonical\`:

\`\`\`json
{
  "category": "auth"
}
\`\`\`

You'll get \`signup_completed\`, \`login_succeeded\`, \`login_failed\`. Use
those exact names — pre-built templates query them.

## Step 2 — client-side: track form submission

  Web (React):
    import { useTrack } from '@sheepit-ai/react';
    function SignupForm() {
      const track = useTrack();
      const onSubmit = async (values) => {
        track('signup_submitted', { method: 'email' });
        try {
          await api.signup(values);
          // success handled server-side (next step)
        } catch (err) {
          track('signup_failed', { reason: err.code });
        }
      };
    }

\`signup_submitted\` is a custom event (not canonical) — it's the
intent-to-signup signal, not the success signal. Include it for funnel
diagnostics; the canonical \`signup_completed\` is server-emit only.

## Step 3 — server-side: track success after DB write

  Node (Fastify / Express):
    import { sheepit } from '../lib/sheepit';
    app.post('/auth/signup', async (req, reply) => {
      const user = await db.user.create({ ... });
      // CRITICAL: track AFTER the DB write, not before
      sheepit.track('signup_completed', { method: 'email', plan: req.body.plan }, user.id);
      return reply.code(201).send({ user });
    });

The user_id binding here is what lets per-user dashboards / cohorts work
later. If you only emit client-side, anonymous_id is the only id and
re-binding to user_id later is awkward.

## Step 4 — verify

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "signup_completed",
    "interval": "hour",
    "range": { "kind": "relative", "last": "today" },
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

You should see counts within ~30s of a real signup. If not, check the
network tab in dev tools — \`/v1/ingest\` should return 200, not 4xx.

## Step 5 — build a custom signup chart

There is no signup starter template. Create a dashboard with \`dashboard_create\`,
then add the verified query from step 4 with \`widget_create\`:

\`\`\`json
{
  "dashboard_id": "<dashboard id>",
  "type": "timeseries",
  "name": "Signups",
  "query": {
    "kind": "timeseries",
    "event": "signup_completed",
    "interval": "hour",
    "range": {
      "kind": "relative",
      "last": "today"
    },
    "aggregation": {
      "kind": "count"
    }
  },
  "viz": {
    "kind": "timeseries",
    "chartType": "line"
  },
  "position": {
    "x": 0,
    "y": 0,
    "w": 6,
    "h": 3
  }
}
\`\`\``,

  add_first_flag: `# Recipe: add the customer's first feature flag

Goal: customer can ship a feature dark + flip it on for a cohort without
a deploy.

## Step 1 — install the SDK (skip if done)

  Web (Next.js):  npm i @sheepit-ai/react @sheepit-ai/sdk-js
  Mount the SheepitProvider at the app root with the publishable key.
  See \`sheepit_help { topic: "sdk_integration" }\` for the snippet.

## Step 2 — pick a flag name

Convention: snake_case, present tense, action-oriented.
  ✓ show_new_pricing, enable_dark_mode, kill_legacy_checkout
  ✗ NewPricing, pricingV2

## Step 3 — read the flag in code

  React:
    import { useFlag } from '@sheepit-ai/react';
    function PricingPage() {
      const showNew = useFlag('show_new_pricing', false);
      return showNew ? <NewPricing /> : <OldPricing />;
    }

The \`false\` default is what users see if the SDK hasn't initialized or
the flag doesn't exist yet — pick a default that means "what they see
today".

## Step 4 — register the flag in Sheepit

Create it right here without leaving the chat:

  \`flag_create\`:

\`\`\`json
{
  "key": "show_new_pricing",
  "name": "Show New Pricing",
  "value_type": "boolean",
  "default_value": false,
  "platforms": [
    "web"
  ]
}
\`\`\`

Match the key in code exactly. \`flag_create\` needs the editor role: the
\`lp_sec_*\` key from \`sheepit login\` acts with the role of the person who
logged in, so a viewer's session can read but not create. Or open
https://www.sheepit.ai/app/flags → New Flag in the dashboard. Edit
metadata later with \`flag_update\`; list with \`flag_list\`.

## Step 5 — turn it on for a cohort

In the dashboard's flag detail:
  - Add a Rule: \`country eq US\` → value \`true\`. 100% of US users see it.
  - Or add a Rollout: 5% → 25% → 100% over a week. Deterministic per
    user_id, so the same user stays in their bucket as you ramp.

## Step 6 — codegen for type-safety

  npx @sheepit-ai/cli codegen

Generates \`src/generated/flags.ts\` with a \`Flags\` const. Swap to:

    const showNew = useFlag(Flags.show_new_pricing, false);

A typo now fails compile, not silent fallback to the default.

## Step 7 — observe

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$page_view",
    "interval": "day",
    "range": { "kind": "relative", "last": "7d" },
    "filters": [
      { "field": "event_properties.path", "op": "eq", "value": "/pricing" }
    ],
    "breakdownProperty": "event_context.flags.show_new_pricing",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

Splits pricing-page views by who saw the new vs old variant. Useful for
spotting "did the new pricing tank conversion?".`,

  wire_release_health: `# Recipe: wire release health

Goal: every deploy creates a Release row in Sheepit, accrues crash-free /
error / latency rollups, and auto-pauses if it goes critical.

## Step 1 — bake appVersion into the SDK

  Web (Next.js, next.config.ts):
    env: { NEXT_PUBLIC_APP_VERSION: process.env.VERCEL_GIT_COMMIT_SHA }
  Then:
    <SheepitProvider config={{
      apiKey: process.env.NEXT_PUBLIC_SHEEPIT_KEY!,
      appVersion: process.env.NEXT_PUBLIC_APP_VERSION,
    }}>

  Server (Node):
    import pkg from './package.json' with { type: 'json' };
    new SheepitServer({ apiKey: process.env.SHEEPIT_SECRET_KEY!, appVersion: pkg.version });

  iOS (appVersion defaults to CFBundleShortVersionString):
    SheepitClient.create(config: .init(apiKey: "lp_pub_..."))

Without appVersion every web and server event has \`release_id = null\` —
release-health is silent.

## Step 2 — create the release from CI (web stack)

In the deploy job, after the build, run:

\`sheepit releases create --version <commit-sha> --platform web --environment-id <env-id>\`

Use the same value the build bakes into \`appVersion\`, so ingest can
match it. Nothing creates releases automatically — a GitHub push is
recorded as a commit, not a release. Android: same command with
\`--platform android\`, the marketing version, and
\`--build-number <build>\` — without it every build of that version
shares one release. Apple: the same, once per platform the build runs
on — SheepitKit reports the device, so a universal app registers
\`--platform ios\` AND \`--platform ipados\` (Mac, Apple TV, Apple Watch:
\`macos\`, \`tvos\`, \`watchos\`). \`--environment <slug>\` works in place of the id.

## Step 3 — verify

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$page_view",
    "interval": "hour",
    "range": { "kind": "relative", "last": "today" },
    "breakdownProperty": "event_context.app.version",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

You should see traffic split by the recent commit shas. The legend
shows \`abc1234 · 2h ago\` (release_resolver enriches with relative
time) once the release exists.

## Step 4 — start a rollout

In /app/releases for the new release: choose Rolling out → set initial
percentage (e.g. 5%). The release auto-advances on a schedule, OR
auto-pauses if crash-free drops > 2pp vs. the prior release with ≥50
sessions in the window.

## Step 5 — observe

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "hour",
    "range": { "kind": "relative", "last": "today" },
    "breakdownProperty": "event_context.app.version",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

If the new release has a higher \`$error\` count than the prior one,
\`$change_regression\` will fire and the dashboard's Errors & Health
template flags it. Roll back via the release's Decision panel or
\`POST /v1/admin/ops/releases/:id/decide\` (CLI: queued).`,

  diagnose_a_regression: `# Recipe: diagnose a regression in prod

Goal: a user reports something broke; figure out when + why + what to
roll back.

## Step 1 — get the timestamp + symptom

Ask the user when they hit the issue + what they were doing. "Around 2pm"
is enough — change-windows are minutes wide, not seconds.

## Step 2 — check ChangeEvents for the hour before

  curl -H "Authorization: Bearer $SHEEPIT_API_KEY" \\
       "https://api.sheepit.ai/v1/changes?to=2026-04-29T14:30:00Z&from=2026-04-29T13:00:00Z"

Returns every flag / rule / rollout / experiment / release / campaign
mutation in the window. 80% of the time the regression name is in the
list (a flag that flipped, a rollout that advanced, a release that
deployed). Each row has \`actorSource\` (jwt / api_key / cli / scheduler /
webhook) so you know if a teammate or an automated process did it.

## Step 3 — query $error in the same window

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "minute",
    "range": { "kind": "absolute", "fromIso": "2026-04-29T13:00:00Z", "toIso": "2026-04-29T15:00:00Z" },
    "breakdownProperty": "event_properties.message",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

If a single message dominates, that's likely the regression. Stack +
URL come back as additional properties.

## Step 4 — break down by version + cohort

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "minute",
    "range": { "kind": "absolute", "fromIso": "2026-04-29T13:00:00Z", "toIso": "2026-04-29T15:00:00Z" },
    "breakdownProperty": "event_context.app.version",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

If only the latest release has errors, the deploy is the cause. Pause
or roll back the rollout (Step 6).

  \`insights_query\`:

\`\`\`json
{
  "query": {
    "kind": "timeseries",
    "event": "$error",
    "interval": "minute",
    "range": { "kind": "absolute", "fromIso": "2026-04-29T13:00:00Z", "toIso": "2026-04-29T15:00:00Z" },
    "breakdownProperty": "event_context.flags.<suspect_flag>",
    "aggregation": { "kind": "count" }
  }
}
\`\`\`

If errors only appear when the flag is on, the flag is the cause.
Kill it with \`sheepit flags kill <key> --reason=<one-liner>\`.

## Step 5 — confirm fix landed

After the rollback / kill, wait ~15 min and re-run the Step 3 query with
the window moved forward: \`fromIso\` = when the fix landed, \`toIso\` = now.
(If the fix landed under an hour ago, \`"range": { "kind": "relative",
"last": "1h" }\` answers the same question.) Error rate should fall to
baseline. If not, you fixed the wrong thing —
go back to Step 2.

## Step 6 — write up the fix

\`feedback_submit\`:

\`\`\`json
{
  "type": "bug",
  "message": "<root cause + remediation>"
}
\`\`\`

so the team has a record. Then in code, write a regression test +
ship a follow-up commit per the bug-fix observability rule (server
telemetry + structured event + test).`,
};
