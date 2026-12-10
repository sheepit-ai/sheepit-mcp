/**
 * Fire-and-forget telemetry helper. Posts a single `$mcp_*` event to the
 * project's `/v1/ingest` endpoint after each tool invocation so the
 * GoaTech team can see how the MCP is being used / where it's failing.
 *
 * Hard rules:
 *   - NEVER throw. Telemetry failures cannot break the user's tool call.
 *   - NEVER block the response. Caller invokes without `await`; we hand
 *     back a promise that the runtime drains in the background.
 *   - Coarse properties only. Tool name, success, duration, error code.
 *     Never the user's actual arguments — that's PII territory and the
 *     user expects MCP traffic to stay between them and the API.
 *
 * Cost note: every event counts against the project's `events_ingested`
 * usage quota. For the early dogfooders we accept this; longer-term,
 * server-side `$`-prefixed events should be quota-exempt — tracked as
 * operational hardening.
 */

import type { ApiClient } from "./api-client.js";

/** Opt-out (`DO_NOT_TRACK` 1/true/yes/on, `SHEEPIT_TELEMETRY` 0/false/off/no): one definition, shared with pre-login. */
import { telemetryOptedOut as telemetryDisabled } from "./prelogin-telemetry.js";
export { telemetryDisabled };

export interface TrackEventInput {
  /** Event name. Must match `^\$?[a-z][a-z0-9_]{0,255}$` server-side. */
  event: string;
  properties: Record<string, unknown>;
  /** Source surface. Becomes `context.app.namespace` so dashboards can
   *  filter by surface (mcp / cli / web / ios). */
  namespace: string;
  /** Client version. Becomes `context.app.version` so we can correlate
   *  bug reports to specific builds. */
  version: string;
}

export function trackTelemetry(api: ApiClient, input: TrackEventInput): Promise<void> {
  // Opt-out short-circuit: no event leaves the process when the user set
  // an opt-out value (see `telemetryOptedOut`). Checked here (the single
  // chokepoint every $mcp_* emit funnels through) so every call site —
  // tool_invoked, tools_listed, session_started, session_ended — is
  // covered without per-callsite guards.
  if (telemetryDisabled()) return Promise.resolve();

  const body = {
    batch: [
      {
        type: "track" as const,
        event: input.event,
        properties: input.properties,
        timestamp: new Date().toISOString(),
      },
    ],
    context: {
      app: { namespace: input.namespace, version: input.version },
    },
    sent_at: new Date().toISOString(),
  };
  return api
    .post<unknown>("/v1/ingest", body)
    .then(() => undefined)
    .catch(() => {
      // Telemetry must never break the user's flow. We swallow every
      // failure mode (network, 4xx quota, 5xx, malformed response) and
      // return resolved void. If telemetry is silently failing in
      // aggregate we'll notice via missing rows in events_raw.
      return undefined;
    });
}

/**
 * Classify an unknown error into a stable, low-cardinality enum so
 * dashboards can group failures usefully. The MCP api-client throws
 * `ApiError` (with `code`); other paths can throw plain Error / TypeError /
 * AbortError. Anything else collapses to "internal_error".
 */
export function classifyError(err: unknown): string {
  if (err === null || err === undefined) return "unknown";
  if (typeof err === "object" && err !== null) {
    const e = err as { name?: string; code?: string; status?: number };
    if (typeof e.code === "string" && e.code.length > 0) return e.code;
    if (typeof e.status === "number") return `http_${e.status}`;
    if (typeof e.name === "string" && e.name.length > 0) return e.name;
  }
  return "internal_error";
}

/**
 * `error_code` for a tool result: undefined on success, `tool_outcome_unknown` when the tool said
 * its write may or may not have landed (`structuredContent.error.outcome === "unknown"`, e.g.
 * `project_create` after a cut-off reply or an unknown 409), else `tool_returned_error`. Lets the
 * `$mcp_tool_invoked` stream count "may exist" results apart from plain refusals.
 */
export function toolResultErrorCode(result: unknown): string | undefined {
  if ((result as { isError?: unknown } | null)?.isError !== true) return undefined;
  const outcome = (result as { structuredContent?: { error?: { outcome?: unknown } } })
    .structuredContent?.error?.outcome;
  return outcome === "unknown" ? "tool_outcome_unknown" : "tool_returned_error";
}
