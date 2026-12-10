/**
 * Agent-environment + MCP-client detection (AGENT_LED_GROWTH_PLAN A4). Pure, no I/O: reads only
 * environment-variable NAMES (never values) and `clientInfo.name`, and returns bounded enums.
 * IDENTICAL COPY in packages/cli/src/lib and packages/mcp/src/lib (published packages carry no
 * shared runtime dependency); `agent-env.copies.test.ts` fails if the copies or the fixture drift.
 * Consumed by `./prelogin-telemetry.ts`.
 */

export const AGENT_ENVS = [
  "claude_code",
  "cursor",
  "codex",
  "windsurf",
  "goose",
  "replit",
  "vscode",
  "ci",
  "non_tty",
  "none",
] as const;
export type AgentEnv = (typeof AGENT_ENVS)[number];

export interface AgentEnvDetection {
  agent_env: AgentEnv;
  /** `env`: a variable named the host outright. `heuristic`: inferred (terminal, TTY, or nothing). */
  agent_confidence: "env" | "heuristic";
}

const hasKey = (env: NodeJS.ProcessEnv, prefix: string): boolean =>
  Object.keys(env).some((k) => k.startsWith(prefix));

/** First match wins; the order is part of the fixture contract. */
export function detectAgentEnv(
  env: NodeJS.ProcessEnv = process.env,
  stdoutIsTTY: boolean = process.stdout.isTTY === true,
): AgentEnvDetection {
  if (env["CLAUDECODE"] || hasKey(env, "CLAUDE_CODE_"))
    return { agent_env: "claude_code", agent_confidence: "env" };
  if (hasKey(env, "CURSOR_")) return { agent_env: "cursor", agent_confidence: "env" };
  if (hasKey(env, "CODEX_")) return { agent_env: "codex", agent_confidence: "env" };
  if (hasKey(env, "WINDSURF_")) return { agent_env: "windsurf", agent_confidence: "env" };
  if (hasKey(env, "GOOSE_")) return { agent_env: "goose", agent_confidence: "env" };
  if (env["REPL_ID"]) return { agent_env: "replit", agent_confidence: "env" };
  if (env["TERM_PROGRAM"] === "vscode")
    return { agent_env: "vscode", agent_confidence: "heuristic" };
  if (env["CI"] || env["GITHUB_ACTIONS"]) return { agent_env: "ci", agent_confidence: "env" };
  if (!stdoutIsTTY) return { agent_env: "non_tty", agent_confidence: "heuristic" };
  return { agent_env: "none", agent_confidence: "heuristic" };
}

export const AGENT_HOSTS = [
  "claude_code",
  "claude_desktop",
  "cursor",
  "codex",
  "windsurf",
  "vscode",
  "zed",
  "cline",
  "goose",
  "gemini_cli",
  "other",
] as const;
export type AgentHost = (typeof AGENT_HOSTS)[number];

/** Ordered: `claude-code` must win over a bare `claude`. Patterns are matched on lowercase input. */
const HOST_PATTERNS: ReadonlyArray<readonly [RegExp, AgentHost]> = [
  [/claude[-_ ]?code/, "claude_code"],
  [/claude/, "claude_desktop"],
  [/cursor/, "cursor"],
  [/codex/, "codex"],
  [/windsurf/, "windsurf"],
  [/visual studio code|vscode|vs code/, "vscode"],
  [/\bzed\b/, "zed"],
  [/cline/, "cline"],
  [/goose/, "goose"],
  [/gemini/, "gemini_cli"],
];

/** `clientInfo.name` from the MCP `initialize` request → a bounded enum. Anything unknown is `other`. */
export function normalizeAgentHost(clientName: string | undefined): AgentHost | undefined {
  if (typeof clientName !== "string" || clientName === "") return undefined;
  const lower = clientName.slice(0, 128).toLowerCase();
  for (const [re, host] of HOST_PATTERNS) if (re.test(lower)) return host;
  return "other";
}

/** `clientInfo.version` kept only when it looks like a version; free text from a peer never passes. */
export function sanitizeClientVersion(v: string | undefined): string | undefined {
  return typeof v === "string" && /^[0-9A-Za-z][0-9A-Za-z._+-]{0,31}$/.test(v) ? v : undefined;
}
