#!/usr/bin/env node
/**
 * Sheepit MCP server — stdio transport.
 *
 * Surface (v1):
 *   - 2  Help / discovery tools (sheepit_help, sheepit_quickstart) —
 *     surface "what can I do?" inside the chat itself
 *   - 6  Campaign tools (list / get / create / update / archive / results)
 *     — registry + measurement only; Sheepit never sends
 *   - 12 Dashboard tools (list / get / create / update / delete /
 *     template_list / template_get / widget_create / widget_update /
 *     widget_delete / insights_query / dashboard_materialize) — Layer 4a
 *   - 3  Release-verdict tools (release_list / release_health /
 *     release_regressions) — pre-computed health verdicts + regression feed
 *   - 6  Flag tools (flag_list / flag_get / flag_create / flag_update /
 *     flag_kill / flag_revive) — agent-native flag setup over /v1/flags
 *   - 1  User-served tool (user_flags_explain) — what an app user's devices
 *     are served and why; read-only over /v1/audience-users/:id/evaluation
 *   - 19 Experiment tools (experiment_list / experiment_get / experiment_create /
 *     experiment_update / experiment_results / experiment_power / experiment_start /
 *     experiment_pause / experiment_resume / experiment_flag_list|bind|update|unbind /
 *     experiment_end_preview / experiment_end / experiment_guardrails_get|set /
 *     guardrail_policy_get / guardrail_exception_list)
 *     — agent-native A/B test setup over /v1/experiments
 *   - 1  Store tool (store_connection_status) — read-only App Store Connect
 *     connection state over /v1/integrations/store/connections
 *   - 3  Feedback tools (feedback_submit / feedback_list / feedback_get) —
 *     pain-point capture in stream; list/get are project-admin reads
 *
 * Auth: reads `~/.sheepit/credentials.json` populated by `sheepit login`.
 * No additional setup needed — same OAuth round-trip works for every
 * surface. Flag + experiment WRITES need a secret (`lp_sec_*`) key with
 * editor role; a dev key can read but gets 403 on create/update.
 *
 * Layer 4 follow-ups still queued:
 *   - Per-rule / per-rollout flag edit (rules + rollout schedule)
 *   - Flag kill / restore tools
 *   - Experiment start / stop / results tools
 *   - Campaign cohort_id forward-compat once Cohort lands
 *
 * Usage:
 *   npx @sheepit-ai/mcp serve     # default — stdio MCP server
 *   npx @sheepit-ai/mcp version
 *
 * Before login the server still starts ("unconfigured mode"): static help + `sheepit_connect`
 * only. The server lifecycle lives in `./server.ts`.
 */

import { stderr, exit, argv } from "node:process";
import { VERSION } from "./generated/build-meta.js";
import { runInstall } from "./install.js";
import { runServer } from "./server.js";

function printVersion(): void {
  stderr.write(`sheepit-mcp ${VERSION}\n`);
}

function printHelp(): void {
  stderr.write(
    [
      "Sheepit MCP server",
      "",
      "Usage:",
      "  sheepit-mcp serve       Run the stdio MCP server (default)",
      "  sheepit-mcp install     Auto-write the MCP entry into your IDE config",
      "                          (Claude Desktop / Cursor / Codex). Dry-run by",
      "                          default; pass --yes to apply.",
      "  sheepit-mcp version     Print version",
      "  sheepit-mcp help        Print this help",
      "",
      "Setup:",
      "  1) sheepit login --device --no-input --source mcp   # populates ~/.sheepit/credentials.json",
      "  2) sheepit-mcp install --yes    # writes the IDE config",
      "  3) Restart your IDE, then ask: 'what can I do with Sheepit?'",
      "",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  const cmd = argv[2] ?? "serve";
  switch (cmd) {
    case "serve":
      await runServer();
      return;
    case "install":
      runInstall(argv.slice(3));
      return;
    case "version":
    case "--version":
    case "-v":
      printVersion();
      return;
    case "help":
    case "--help":
    case "-h":
      printHelp();
      return;
    default:
      stderr.write(`Unknown command: ${cmd}\n`);
      printHelp();
      exit(1);
  }
}

main().catch((err) => {
  stderr.write(`[sheepit-mcp] fatal: ${(err as Error).message}\n`);
  exit(1);
});
