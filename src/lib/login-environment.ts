/**
 * Signals that a browser-callback (loopback PKCE) login is unlikely to work here (AGENT_LED_GROWTH_PLAN
 * B4c). Pure: reads environment-variable presence and one container marker file, nothing else.
 * Terminal attachment (TTY) is deliberately NOT here: the CLI checks it itself, while the MCP server
 * always runs on a pipe and would report it on every start.
 * IDENTICAL COPY in packages/cli/src/lib and packages/mcp/src/lib; `agent-env.copies.test.ts` fails on drift.
 */

import { existsSync } from "node:fs";

export const SANDBOX_SIGNALS = ["ci", "ssh", "container", "no_display", "sandbox"] as const;
export type SandboxSignal = (typeof SANDBOX_SIGNALS)[number];

const hasKey = (env: NodeJS.ProcessEnv, prefix: string): boolean =>
  Object.keys(env).some((k) => k.startsWith(prefix));

export function sandboxSignals(
  env: NodeJS.ProcessEnv = process.env,
  opts: { platform?: string; exists?: (path: string) => boolean } = {},
): SandboxSignal[] {
  const platform = opts.platform ?? process.platform;
  const exists = opts.exists ?? existsSync;
  const out: SandboxSignal[] = [];
  if (env["CI"] || env["GITHUB_ACTIONS"]) out.push("ci");
  if (env["SSH_CONNECTION"] || env["SSH_CLIENT"] || env["SSH_TTY"]) out.push("ssh");
  if (exists("/.dockerenv") || env["KUBERNETES_SERVICE_HOST"] || env["container"])
    out.push("container");
  if (platform === "linux" && !env["DISPLAY"] && !env["WAYLAND_DISPLAY"]) out.push("no_display");
  // Hosts whose shell runs apart from the user's browser: Codex's sandbox, Claude Code on the web,
  // Replit, Codespaces, Gitpod.
  if (
    hasKey(env, "CODEX_SANDBOX") ||
    env["CLAUDE_CODE_REMOTE"] ||
    env["REPL_ID"] ||
    env["CODESPACES"] ||
    env["GITPOD_WORKSPACE_ID"]
  )
    out.push("sandbox");
  return out;
}
