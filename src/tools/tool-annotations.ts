/**
 * Behaviour hints for every registered tool, in one reviewable table.
 *
 * Both connector directories scan `tools/list` for `readOnlyHint` / `destructiveHint` (and OpenAI
 * also `openWorldHint`), and a future remote transport classifies tools by these same fields, so
 * the table is the single source of truth and `registry.test.ts` fails when a tool lacks an entry.
 * `project_create`, `flag_kill` and `flag_revive` carry their hints inline and are not repeated.
 *
 * Classes: read = no write of any kind; add = creates new state; change = overwrites existing
 * state in place; remove = deletes, archives or detaches. `openWorldHint` is false everywhere:
 * every tool talks only to the user's own Sheepit project (or a local setting), never the web.
 */

import type { Tool, ToolAnnotations } from "./define.js";

type Kind = "read" | "add" | "change" | "remove";

const READ = [
  "sheepit_help",
  "sheepit_quickstart",
  "sheepit_connect",
  "environment_list",
  "event_catalog_canonical",
  "group_list",
  "campaign_list",
  "campaign_get",
  "campaign_results",
  "dashboard_list",
  "dashboard_get",
  "dashboard_template_list",
  "dashboard_template_get",
  // POST /v1/insights/query is a query, not a write.
  "insights_query",
  "release_list",
  "release_health",
  "release_regressions",
  "flag_list",
  "flag_get",
  "user_flags_explain",
  "rule_list",
  "experiment_list",
  "experiment_get",
  "experiment_results",
  // POST /v1/experiments/power is a calculation, not a write.
  "experiment_power",
  "experiment_flag_list",
  "experiment_end_preview",
  "experiment_guardrails_get",
  "guardrail_policy_get",
  "guardrail_exception_list",
  "store_connection_status",
  "feedback_list",
  "feedback_get",
  "search_tools",
  "load_tool",
];
const ADD = [
  "group_create",
  "group_add_member",
  "campaign_create",
  "dashboard_create",
  "widget_create",
  "dashboard_materialize",
  "flag_create",
  "rule_create",
  "experiment_create",
  "experiment_flag_bind",
  "feedback_submit",
];
const CHANGE = [
  "campaign_update",
  "dashboard_update",
  "widget_update",
  "flag_update",
  "rule_update",
  "experiment_update",
  "experiment_flag_update",
  "experiment_start",
  "experiment_pause",
  "experiment_resume",
  // Ends the experiment for good (completed); a repeat of the same decision replays it (already_ended).
  "experiment_end",
  // A looser value files a request instead of writing; a stricter one overwrites in place.
  "experiment_guardrails_set",
  // Overwrites the one saved default in the local credentials file; idempotent.
  "environment_use",
];
const REMOVE = [
  "group_remove_member",
  "campaign_archive",
  "dashboard_delete",
  "widget_delete",
  "experiment_flag_unbind",
];

const KIND = new Map<string, Kind>([
  ...READ.map((n) => [n, "read"] as const),
  ...ADD.map((n) => [n, "add"] as const),
  ...CHANGE.map((n) => [n, "change"] as const),
  ...REMOVE.map((n) => [n, "remove"] as const),
]);

/** Every name the table classifies; `registry.test.ts` checks each is a real tool. */
export const CLASSIFIED_TOOL_NAMES: readonly string[] = [...KIND.keys()];

function hintsFor(kind: Kind, title: string): ToolAnnotations {
  const base = { title, openWorldHint: false };
  switch (kind) {
    case "read":
      return { ...base, readOnlyHint: true, destructiveHint: false, idempotentHint: true };
    case "add":
      return { ...base, readOnlyHint: false, destructiveHint: false, idempotentHint: false };
    case "change":
      return { ...base, readOnlyHint: false, destructiveHint: true, idempotentHint: true };
    case "remove":
      return { ...base, readOnlyHint: false, destructiveHint: true, idempotentHint: true };
  }
}

/**
 * Fill in `annotations` from the table; a tool's own inline annotations win field by field, EXCEPT
 * `readOnlyHint`: the remote transport exposes tools on that bit alone, so the table is its only
 * source and an inline value can neither widen nor narrow it.
 */
export function withAnnotations(tools: Tool[]): Tool[] {
  return tools.map((t) => {
    const kind = KIND.get(t.name);
    // Unclassified: never claim read-only (the remote transport fails closed on that bit).
    if (!kind) {
      return t.annotations?.readOnlyHint === true
        ? { ...t, annotations: { ...t.annotations, readOnlyHint: false } }
        : t;
    }
    const hints = hintsFor(kind, t.title);
    return {
      ...t,
      annotations: { ...hints, ...t.annotations, readOnlyHint: hints.readOnlyHint },
    };
  });
}
