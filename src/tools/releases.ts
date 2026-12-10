/**
 * Release-verdict MCP tools — first-class demo path for release intelligence.
 *
 * Three tools surface pre-computed server verdicts so the LLM can narrate
 * them without recomputing math. GoaTech runs ZERO server-side LLM/ML —
 * the health_score/health_status on each tool result is computed by
 * computeHealthScore() on the API side and written to the Release row +
 * ReleaseHealthSnapshot. These tools wrap:
 *
 *   release_list       → GET /v1/releases
 *   release_health     → GET /v1/releases/:id/health + GET /v1/releases/:id (parallel)
 *   release_regressions → GET /v1/releases/regressions
 *
 * Sanitised fields (tool-poisoning vectors):
 *   release.version, release.pr_title, release.branch — customer-controlled
 *   release.regression_evidence.prev_version — customer-controlled version str
 *   regression.version, regression.change_entity_key — flag/entity key
 *
 * Reference: src/lib/untrust.ts for the sanitise + wrap pattern.
 */

import { z } from "zod";
import type { ApiClient } from "../lib/api-client.js";
import {
  type EnvironmentResolver,
  describeScope,
  environmentSlugField,
  scopeStructured,
} from "../lib/environments.js";
import { wrapUntrusted, sanitizeUntrustedFields } from "../lib/untrust.js";
import { type Tool, defineTool } from "./define.js";

// ── Tool-poisoning vector fields ────────────────────────────────────────────
// Fields that customers control and that round-trip through the LLM channel.
// `regression_evidence.prev_version` is a customer-controlled release-version
// string carried inside the evidence object — it must be sanitised in the
// structuredContent channel like every other untrusted string (the text channel
// wraps it via wrapUntrusted separately). Nested dot-path supported by applyAtPath.
const RELEASE_UNTRUSTED_FIELDS = [
  "version",
  "pr_title",
  "branch",
  "regression_evidence.prev_version",
];
const RELEASE_LIST_UNTRUSTED_FIELDS = RELEASE_UNTRUSTED_FIELDS.map((f) => `*.${f}`);
// change_at and change_event_id are customer-emitted ($change_regression event_properties)
// and must be treated as untrusted even though the API Zod tightens them to datetime/uuid.
// Defense-in-depth: the MCP layer sanitises regardless of whether the API validated.
const REGRESSION_UNTRUSTED_FIELDS = [
  "regressions.*.version",
  "regressions.*.change_entity_key",
  "regressions.*.change_at",
  "regressions.*.change_event_id",
];

// ── Response envelope shapes ────────────────────────────────────────────────

/**
 * Durable regression-evidence numbers carried on the release detail/list
 * responses (Zod-parsed server-side; shape mirrors `regressionEvidenceSchema`
 * in @goatech/shared). The numeric/enum fields are safe to surface as-is, but
 * `prev_version` is a customer-controlled string — it IS sanitised in the
 * structuredContent channel (see RELEASE_UNTRUSTED_FIELDS) and wrapped in the
 * text channel, exactly like the top-level `version`.
 */
interface RegressionEvidence {
  method?: string | null;
  crash_free_rate?: number | null;
  crash_free_delta?: number | null;
  total_sessions?: number | null;
  total_crashes?: number | null;
  prev_release_id?: string | null;
  prev_version?: string | null;
  prev_sessions?: number | null;
  wilson_ci_lo?: number | null;
  [k: string]: unknown;
}

interface ReleaseItem {
  id: string;
  version: string;
  platform: string;
  channel: string;
  status: string;
  rollout_pct: number;
  health_status: string | null;
  health_score: number | null;
  /** Absent on servers older than BYOC 0.5.0. */
  signals_measured?: number | null;
  limited_data?: boolean;
  crash_free_rate: number | null;
  error_rate: number | null;
  p50_latency_ms: number | null;
  p99_latency_ms: number | null;
  commit_sha: string | null;
  pr_number: number | null;
  pr_title: string | null;
  branch: string | null;
  // Durable two-tier regression verdict (matches ReleaseResponse in
  // api-contracts.ts). null == not regressing. Numeric/enum evidence is safe
  // to surface unsanitised (see RegressionEvidence note above).
  regression_tier?: "emerging" | "confirmed" | null;
  regression_detected_at?: string | null;
  regression_evidence?: RegressionEvidence | null;
  deployed_at: string | null;
  created_at: string;
  [k: string]: unknown;
}

interface ReleaseListEnvelope {
  data: ReleaseItem[];
  pagination: { cursor: string | null; has_more: boolean };
}

interface ReleaseDetailEnvelope {
  data: ReleaseItem & {
    commit_count: number;
  };
}

interface HealthSnapshotEnvelope {
  data: {
    release_id: string;
    environment_id: string;
    window_minutes: number;
    window_start: string | null;
    window_end: string | null;
    total_sessions: number | null;
    crash_free_rate: number | null;
    error_rate: number | null;
    handled_errors?: number | null;
    /** Refused crash reports beside (never inside) crash_free_rate; null/absent on older servers. */
    throttled_crash_reports?: number | null;
    p50_api_latency_ms: number | null;
    p95_api_latency_ms: number | null;
    conversion_rate: number | null;
    health_score: number | null;
    health_status: string | null;
    /** Absent on servers older than BYOC 0.5.0. */
    signals_measured?: number | null;
    limited_data?: boolean;
    prev_release_id: string | null;
    crash_rate_delta: number | null;
    latency_delta_ms: number | null;
  };
}

interface RegressionEntry {
  kind: string;
  release_id: string;
  version: string;
  detected_at: string;
  crash_free_delta: number;
  crash_free_rate: number;
  total_sessions: number;
  prev_release_id: string | null;
  crash_rate_delta: number | null;
  error_rate: number | null;
  p95_api_latency_ms: number | null;
  change_event_id: string | null;
  change_entity_key: string | null;
  change_at: string | null;
  pre_crash_free_rate: number | null;
  post_crash_free_rate: number | null;
  pre_sessions: number | null;
  post_sessions: number | null;
}

interface RegressionsEnvelope {
  data: {
    regressions: RegressionEntry[];
    since: string;
    count: number;
  };
}

interface ReleaseToolDeps {
  api: ApiClient;
  environments: EnvironmentResolver;
}

/**
 * Narrate the pre-computed regression verdict carried on a release. The tier
 * ("emerging"/"confirmed") is computed server-side — we NARRATE it, we never
 * derive it from the evidence numbers. Returns "" when not regressing so the
 * caller can append unconditionally. `prev_version` is wrapped via wrapUntrusted
 * (customer-controlled string); the numeric fields are surfaced as-is. The
 * "down Npp" phrasing matches the web regression banner for a consistent
 * customer mental model across surfaces.
 */
function regressionLine(r: ReleaseItem): string {
  const tier = r.regression_tier;
  if (tier !== "emerging" && tier !== "confirmed") return "";
  const ev = r.regression_evidence ?? {};
  const delta =
    typeof ev.crash_free_delta === "number"
      ? `down ${Math.abs(ev.crash_free_delta).toFixed(2)}pp`
      : "n/a";
  const prev = ev.prev_version ? ` vs ${wrapUntrusted(ev.prev_version)}` : "";
  const sessions = typeof ev.total_sessions === "number" ? ` (${ev.total_sessions} sessions)` : "";
  return `\n  regression: ${tier} — crash-free ${delta}${prev}${sessions}`;
}

// ── Input schemas ────────────────────────────────────────────────────────────

/**
 * The canonical release platforms (`PLATFORM_CANONICAL` in the shared package, which this
 * published package cannot import — pinned by `release-platforms.contract.test.ts`), plus the
 * two spellings older callers send: `backend` (the API reads it as `server`) and `all`.
 */
export const RELEASE_LIST_PLATFORMS = [
  "web",
  "ios",
  "ipados",
  "macos",
  "tvos",
  "watchos",
  "android",
  "server",
  "backend",
  "all",
] as const;

const listInputSchema = z.object({
  environment_id: z.string().uuid().optional().describe("Filter to a specific environment."),
  environment: environmentSlugField.optional(),
  platform: z
    .enum(RELEASE_LIST_PLATFORMS)
    .optional()
    .describe(
      "Filter by platform. `backend` is the legacy spelling of `server`; `all` (or omitting it) lists every platform.",
    ),
  channel: z.enum(["internal", "beta", "canary", "production"]).optional(),
  status: z
    .enum(["created", "deploying", "rolling_out", "active", "paused", "rolled_back", "superseded"])
    .optional(),
  cursor: z.string().uuid().optional().describe("Pagination cursor from a prior call."),
  limit: z.coerce.number().int().min(1).max(100).default(25).describe("Page size (1-100)."),
});

const healthInputSchema = z.object({
  release_id: z.string().uuid().describe("UUID of the release to inspect."),
  environment_id: z
    .string()
    .uuid()
    .optional()
    .describe("Filter health snapshot to a specific environment."),
  environment: environmentSlugField.optional(),
  window_minutes: z.coerce
    .number()
    .int()
    .min(5)
    .max(10080)
    .default(60)
    .describe("Rolling window in minutes for the health signals (5–10080, default 60)."),
});

const regressionsInputSchema = z.object({
  since: z
    .string()
    .datetime()
    .optional()
    .describe("ISO timestamp lower bound. Defaults to 24 h ago."),
  environment_id: z.string().uuid().optional().describe("Filter regressions to one environment."),
  environment: environmentSlugField.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("Max regressions to return (1-100)."),
});

// ── Tool builder ─────────────────────────────────────────────────────────────

/** An unscored release (status "unknown", or no number) reads "unknown", never a bare 0 or "?". */
function scoreText(score: number | null, status: string | null): string {
  return typeof score === "number" && status !== "unknown" ? String(score) : "unknown";
}

export function buildReleaseTools({ api, environments }: ReleaseToolDeps): Tool[] {
  return [
    // ── release_list ───────────────────────────────────────────────────────

    defineTool({
      name: "release_list",
      title: "List releases with current health verdicts",
      description:
        "List releases newest-first with each release's CURRENT pre-computed health verdict " +
        "(healthy/degraded/critical/unknown) and crash-free + error + latency rates. " +
        "The verdict is computed server-side — read health_status, do not recompute it from the rates. " +
        "Filter by platform, channel, or status (status='active' means deployed to production). " +
        "Supports cursor pagination: pass cursor from pagination.cursor to fetch the next page. " +
        "Use release_health for the full four-signal breakdown of one release, " +
        "and release_regressions to find releases that got WORSE.",
      inputSchema: listInputSchema,
      async handler(input) {
        const selection = await environments.select(input, "all");
        if (!selection.ok) return selection.result;
        const { scope } = selection;
        const query: Record<string, string | number | boolean | undefined> = {};
        if (scope.kind === "one") query.environment_id = scope.send;
        // `all` means no platform filter. Forwarded, the API matches it literally (rows stored as
        // "all"), and an agent would report "no releases" for the whole project.
        if (input.platform && input.platform !== "all") query.platform = input.platform;
        if (input.channel) query.channel = input.channel;
        if (input.status) query.status = input.status;
        if (input.cursor) query.cursor = input.cursor;
        query.limit = input.limit;

        const res = await api.get<ReleaseListEnvelope>("/v1/releases", query);

        // Build text channel from ORIGINAL strings (wrapped via wrapUntrusted)
        // BEFORE sanitising structuredContent. sanitizeUntrustedFields mutates
        // res.data in place — if we built text after that call, wrapUntrusted
        // would wrap already-stripped content instead of the raw input.
        const lines =
          res.data.length === 0
            ? "No releases found."
            : res.data
                .map((r) => {
                  const verdict = r.health_status ?? "unknown";
                  const cfr =
                    typeof r.crash_free_rate === "number"
                      ? `${r.crash_free_rate.toFixed(2)}% cfr`
                      : "cfr n/a";
                  // Compact regression marker — only when the pre-computed tier
                  // says the release is regressing. Narrate the tier, don't derive it.
                  const regr =
                    r.regression_tier === "emerging" || r.regression_tier === "confirmed"
                      ? ` ⚠ regression:${r.regression_tier}`
                      : "";
                  return (
                    ` • ${wrapUntrusted(r.version)} [${r.platform}/${r.channel}] ` +
                    `${verdict} score=${scoreText(r.health_score, r.health_status)}` +
                    (r.limited_data === true
                      ? ` (limited data: ${r.signals_measured ?? "?"} of 4 signals)`
                      : "") +
                    ` ${cfr}${regr} — id ${r.id}`
                  );
                })
                .join("\n");

        // Now sanitise the structured payload (strips dangerous code points for
        // the structuredContent channel which MCP hosts may surface to the model).
        sanitizeUntrustedFields(res.data, RELEASE_LIST_UNTRUSTED_FIELDS);

        return {
          content: [
            {
              type: "text",
              text: `${res.data.length} release${res.data.length === 1 ? "" : "s"} in ${describeScope(scope)}:\n${lines}`,
            },
          ],
          structuredContent: {
            environment: scopeStructured(scope),
            releases: res.data.map((r) => ({
              id: r.id,
              version: r.version,
              platform: r.platform,
              channel: r.channel,
              status: r.status,
              rollout_pct: r.rollout_pct,
              health_status: r.health_status,
              health_score: r.health_score,
              // null from servers older than BYOC 0.5.0 (unknown, not "full data").
              signals_measured: r.signals_measured ?? null,
              limited_data: r.limited_data ?? null,
              crash_free_rate: r.crash_free_rate,
              error_rate: r.error_rate,
              // p50 + p99 both surfaced for parity with release_health's
              // signals block (which returns p50_api_latency_ms).
              p50_latency_ms: r.p50_latency_ms,
              p99_latency_ms: r.p99_latency_ms,
              commit_sha: r.commit_sha,
              pr_number: r.pr_number,
              pr_title: r.pr_title,
              branch: r.branch,
              // Durable regression verdict (narrate, never derive). null == not regressing.
              regression_tier: r.regression_tier ?? null,
              deployed_at: r.deployed_at,
              created_at: r.created_at,
            })),
            pagination: res.pagination,
          },
        };
      },
    }),

    // ── release_health ─────────────────────────────────────────────────────

    defineTool({
      name: "release_health",
      title: "Full health verdict + four signals for one release",
      description:
        "Return the full pre-computed health verdict and all four signals (crash-free, error rate, " +
        "p95 latency, conversion) for ONE release, plus code context (commit SHA, PR number, PR title, " +
        "branch, commit count) and the delta vs the prior release. " +
        "A server API key (dashboard or automation) reads health only for releases in its OWN " +
        "environment; for a release elsewhere this tool says so, and `release_list` with " +
        "`environment` still shows its rates. A `sheepit login` key reads any environment of its " +
        "project (servers 0.6+; an older server limits it to Production like a server key). " +
        "health_status and health_score are authoritative — narrate " +
        "them, never derive your own verdict from the individual rates. " +
        "When limited_data is true the score rests on only signals_measured of the four signals " +
        "(typically crash-free and error rate, with no latency or conversion): say so, and call it an " +
        "early sign rather than a verdict. " +
        "When the release is regressing, also narrates the pre-computed regression confidence tier " +
        "(emerging = drop seen, confidence building; confirmed = regression gate fired) plus its " +
        "evidence (crash-free delta, prior version, sessions) — narrate the tier, never compute it. " +
        "conversion_rate may be null when business metrics are not instrumented for this project; " +
        "do not treat null as 0%. " +
        "error_rate and health_score exclude HANDLED errors (captured via captureError, type='handled') " +
        "and SDK-internal errors, matching crash-free / stability metrics elsewhere in the industry; " +
        "handled errors are reported separately as handled_errors (a count in the same window) so they " +
        "stay visible without moving the verdict. " +
        "If handled_errors is absent from the response, the server (e.g. an older self-hosted install) " +
        "predates this rule and its error_rate still INCLUDES handled errors — say so instead of " +
        "claiming the exclusion.",
      inputSchema: healthInputSchema,
      async handler(input) {
        const { release_id, window_minutes } = input;
        // Only an environment passed to THIS call is sent, never the saved global one: the API
        // compares the query's environment with the release's and refuses a mismatch (#1366).
        const selection = await environments.select(input, "all", { sticky: false });
        if (!selection.ok) return selection.result;
        const environment_id = selection.scope.kind === "one" ? selection.scope.send : undefined;

        // Fetch health snapshot + release detail in parallel to build the full
        // four-signal + code context response without two sequential round-trips.
        // Use allSettled so one 404 doesn't sink both calls — lets us return
        // a helpful message when the release exists but has no snapshot yet.
        const healthQuery: Record<string, string | number | boolean | undefined> = {
          window_minutes,
        };
        if (environment_id) healthQuery.environment_id = environment_id;

        const [healthSettled, detailSettled] = await Promise.allSettled([
          api.get<HealthSnapshotEnvelope>(`/v1/releases/${release_id}/health`, healthQuery),
          api.get<ReleaseDetailEnvelope>(`/v1/releases/${release_id}`),
        ]);

        // Detail rejection: ONLY a 404 means the release genuinely does not
        // exist. Any other rejection (401/403/429/5xx/network) is a real
        // failure — rethrow so the central handler in src/index.ts surfaces
        // the actual status + recoveryHint instead of mislabelling every
        // failure as "not found". (ApiError carries `.status`; a plain
        // Error with no status falls through to the rethrow, which is the
        // safe default — "unknown failure" is never "not found".)
        if (detailSettled.status === "rejected") {
          const reason = detailSettled.reason as { status?: number } | undefined;
          if (reason?.status !== 404) throw detailSettled.reason;
          return {
            content: [
              {
                type: "text",
                text: `Release ${release_id} not found.`,
              },
            ],
            structuredContent: { error: "NOT_FOUND", release_id },
            // Resource-not-found is a tool error in this codebase — mirrors
            // dashboard_template_get's "Unknown template" isError convention.
            isError: true,
          };
        }

        const d = detailSettled.value.data;

        // Health rejection: ONLY a 404 means "release exists but has no snapshot
        // yet". Any other rejection (401/403/429/5xx/network) is a real failure —
        // rethrow so the central handler surfaces the true status + recoveryHint
        // instead of telling the user to "check back after the first telemetry
        // window" for data that will never arrive. (Symmetric with the detail
        // branch above; same guard, same safe default for null/non-object reason.)
        if (healthSettled.status === "rejected") {
          const healthReason = healthSettled.reason as
            | { status?: number; code?: string }
            | undefined;
          // Two causes. A query `environment` that differs from the release's is a mismatch the
          // caller made (a login key on 0.6+ servers is never gated by its own environment).
          // Otherwise a SERVER key is pinned to its own environment (`release-health-scope.ts`).
          // No key or role reaches it, so the generic 403 hint ("try an admin key") would mislead.
          if (healthReason?.status === 403 && healthReason.code === "SCOPE_REQUIRED") {
            const releaseEnv = typeof d.environment_id === "string" ? d.environment_id : null;
            const releaseScope = releaseEnv ? await environments.scopeOf(releaseEnv) : null;
            const releaseText = releaseScope ? describeScope(releaseScope) : "another environment";
            const asked = environment_id !== undefined && environment_id !== releaseEnv;
            let hint: string;
            if (asked) {
              hint =
                `You asked for a different environment than the release's. Retry without \`environment\`` +
                `${releaseScope ? `, or with ${releaseText}` : ""}.`;
            } else {
              const keySelection = await environments.select({}, "key", { sticky: false });
              const keyText = keySelection.ok
                ? describeScope(keySelection.scope)
                : "its own environment";
              hint =
                `This server API key reads release health only in ${keyText}, so no \`environment\` value reaches it ` +
                "(on 0.6+ servers a key from `sheepit login` reads any environment of its project). " +
                "Its rates are in `release_list` with `environment` set to its slug, or open it in the dashboard.";
            }
            return {
              content: [
                {
                  type: "text",
                  text: `Release ${wrapUntrusted(d.version)} is in ${releaseText}. ${hint}`,
                },
              ],
              isError: true,
              structuredContent: {
                error: "OTHER_ENVIRONMENT",
                release_id,
                environment: releaseScope ? scopeStructured(releaseScope) : null,
              },
            };
          }
          if (healthReason?.status !== 404) throw healthSettled.reason;
          // Build text from original (unsanitised) before mutating for structuredContent
          const versionText = wrapUntrusted(d.version);
          sanitizeUntrustedFields(d, RELEASE_UNTRUSTED_FIELDS);
          return {
            content: [
              {
                type: "text",
                text:
                  `Release ${versionText} (${d.platform}/${d.channel}) found but has no health ` +
                  `snapshots yet — check back after the first telemetry window.`,
              },
            ],
            structuredContent: {
              error: "NO_SNAPSHOT",
              release: {
                id: d.id,
                version: d.version,
                platform: d.platform,
                channel: d.channel,
                status: d.status,
              },
            },
          };
        }

        const h = healthSettled.value.data;
        // A key reads only its own environment's releases (`release-health-scope.ts`), so name
        // the snapshot's environment rather than what was asked for.
        const healthScope = await environments.scopeOf(h.environment_id);

        // Build text channel from ORIGINAL strings BEFORE sanitising structuredContent.
        const versionText = wrapUntrusted(d.version);
        const branchText = wrapUntrusted(d.branch ?? "");
        const prTitleText = typeof d.pr_number === "number" ? wrapUntrusted(d.pr_title ?? "") : "";

        // Sanitise tool-poisoning vectors for structuredContent
        sanitizeUntrustedFields(d, RELEASE_UNTRUSTED_FIELDS);

        const verdict = h.health_status ?? "unknown";
        const score = scoreText(h.health_score, h.health_status);
        const cfr =
          typeof h.crash_free_rate === "number" ? `${h.crash_free_rate.toFixed(2)}%` : "n/a";
        const conv =
          typeof h.conversion_rate === "number"
            ? `${h.conversion_rate.toFixed(2)}%`
            : "not instrumented";

        // Use pre-computed wrapped text (versionText/branchText/prTitleText built before
        // sanitiseUntrustedFields mutated d). d.version/branch/pr_title are now stripped.
        return {
          content: [
            {
              type: "text",
              text:
                `Release ${versionText} (${d.platform}/${d.channel}) in ${describeScope(healthScope)} — ` +
                `verdict: ${verdict} (score ${score})\n` +
                (h.limited_data === true
                  ? `  limited data: scored from ${h.signals_measured ?? "?"} of 4 signals; an early sign, not a verdict\n`
                  : "") +
                `  crash-free: ${cfr}  error-rate: ${typeof h.error_rate === "number" ? `${h.error_rate.toFixed(2)}%` : "n/a"}  ` +
                (typeof h.handled_errors === "number"
                  ? `handled errors (not in error-rate): ${h.handled_errors}  `
                  : "") +
                `p95 latency: ${typeof h.p95_api_latency_ms === "number" ? `${h.p95_api_latency_ms}ms` : "n/a"}  ` +
                `conversion: ${conv}\n` +
                `  sessions: ${h.total_sessions ?? "n/a"}  window: ${window_minutes}min\n` +
                (typeof h.throttled_crash_reports === "number" && h.throttled_crash_reports > 0
                  ? `  ${h.throttled_crash_reports} more crash reports were rate-limited (not counted in crash-free)\n`
                  : "") +
                (h.prev_release_id
                  ? `  vs prior: crash_delta=${typeof h.crash_rate_delta === "number" ? `${h.crash_rate_delta.toFixed(2)}pp` : "n/a"}  ` +
                    `latency_delta=${typeof h.latency_delta_ms === "number" ? `${h.latency_delta_ms}ms` : "n/a"}\n`
                  : "  no prior release for comparison\n") +
                `  commit: ${d.commit_sha ?? "n/a"}  branch: ${branchText}  ` +
                `PR: ${typeof d.pr_number === "number" ? `#${d.pr_number} ${prTitleText}` : "n/a"}` +
                // Narrate the pre-computed regression verdict (emerging/confirmed)
                // when present. Empty string when not regressing.
                regressionLine(d),
            },
          ],
          structuredContent: {
            environment: scopeStructured(healthScope),
            verdict: {
              health_status: h.health_status,
              health_score: h.health_score,
              // null on servers older than BYOC 0.5.0 (unknown, not "full data").
              signals_measured: h.signals_measured ?? null,
              limited_data: h.limited_data ?? null,
              // Durable regression verdict (narrate, never derive). Evidence is
              // numeric/enum — safe to surface unsanitised.
              regression_tier: d.regression_tier ?? null,
              regression_detected_at: d.regression_detected_at ?? null,
              regression_evidence: d.regression_evidence ?? null,
            },
            release: {
              id: d.id,
              version: d.version,
              platform: d.platform,
              channel: d.channel,
              status: d.status,
              rollout_pct: d.rollout_pct,
              commit_sha: d.commit_sha,
              branch: d.branch,
              pr_number: d.pr_number,
              pr_title: d.pr_title,
              commit_count: d.commit_count,
            },
            signals: {
              crash_free_rate: h.crash_free_rate,
              error_rate: h.error_rate,
              handled_errors: h.handled_errors ?? null,
              throttled_crash_reports: h.throttled_crash_reports ?? null,
              p95_api_latency_ms: h.p95_api_latency_ms,
              p50_api_latency_ms: h.p50_api_latency_ms,
              conversion_rate: h.conversion_rate,
              total_sessions: h.total_sessions,
              window_minutes: h.window_minutes,
              window_start: h.window_start,
              window_end: h.window_end,
            },
            comparison: {
              prev_release_id: h.prev_release_id,
              crash_rate_delta: h.crash_rate_delta,
              latency_delta_ms: h.latency_delta_ms,
            },
          },
        };
      },
    }),

    // ── release_regressions ────────────────────────────────────────────────

    defineTool({
      name: "release_regressions",
      title: "List releases that regressed",
      description:
        "List releases that REGRESSED (crash-free rate dropped past the server's significance gate), " +
        "newest-first, optionally since a timestamp. " +
        "kind='release' means the release degraded vs the prior release; " +
        "kind='change' means it degraded right after a specific flag/config change (see change_entity_key). " +
        "The drop is detected server-side — report crash_free_delta as given, do not recompute it. " +
        "crash_free_delta of 0 on a kind='change' entry may mean the delta was not computable — " +
        "check pre/post_crash_free_rate to confirm before treating 0 as a true no-change reading. " +
        "Use release_health(release_id) to investigate a specific regression in depth.",
      inputSchema: regressionsInputSchema,
      async handler(input) {
        const query: Record<string, string | number | boolean | undefined> = {
          limit: input.limit,
        };
        const selection = await environments.select(input, "all");
        if (!selection.ok) return selection.result;
        const { scope } = selection;
        if (input.since) query.since = input.since;
        if (scope.kind === "one") query.environment_id = scope.send;

        const res = await api.get<RegressionsEnvelope>("/v1/releases/regressions", query);

        const { regressions, since, count } = res.data;

        // Build text channel from ORIGINAL strings (wrapped via wrapUntrusted)
        // BEFORE sanitising structuredContent. sanitizeUntrustedFields mutates
        // res.data in place — building text after that call would wrap already-stripped content.
        const lines =
          count === 0
            ? `No regressions detected since ${since}.`
            : regressions
                .map((r) => {
                  const delta = r.crash_free_delta.toFixed(2);
                  const label =
                    r.kind === "change"
                      ? `after change ${wrapUntrusted(r.change_entity_key ?? "unknown")}`
                      : "vs prior release";
                  return ` • ${wrapUntrusted(r.version)} [${r.kind}] crash_free_delta=${delta}pp ${label} — id ${r.release_id}`;
                })
                .join("\n");

        // Sanitise customer-controlled strings in structuredContent (version,
        // change_entity_key, change_at, change_event_id are tool-poisoning vectors).
        sanitizeUntrustedFields(res.data, REGRESSION_UNTRUSTED_FIELDS);

        return {
          content: [
            {
              type: "text",
              text: `${count} regression${count === 1 ? "" : "s"} in ${describeScope(scope)} since ${since}:\n${lines}`,
            },
          ],
          structuredContent: {
            environment: scopeStructured(scope),
            regressions,
            since,
            count,
          },
        };
      },
    }),
  ];
}
