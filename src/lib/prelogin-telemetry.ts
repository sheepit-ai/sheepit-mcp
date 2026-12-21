/**
 * Pre-login telemetry (AGENT_LED_GROWTH_PLAN A4, founder 2026-12-03: opt-out). Before a customer
 * key exists there is no project to post to, so coarse events go to Sheepit's OWN project with a
 * publishable key baked at build time (`../generated/telemetry-target.ts`; empty = emitter off).
 * Post-login telemetry is unchanged and still goes to the customer's project.
 *
 * Contract, pinned by prelogin-telemetry.test.ts: opt-out vars (`telemetryOptedOut`) suppress every
 * post; properties are PICKED through `PRELOGIN_PROPERTY_ALLOW_LIST` (an allow-list, not a
 * denylist: no cwd, repo, package names, argv, paths or hostnames); first run prints one stderr
 * line and remembers it in `~/.sheepit/telemetry-notice` (a notice that only reached a non-terminal
 * stderr, e.g. an IDE's MCP log, is shown once more on a terminal); never throws, 1.5s timeout,
 * nothing is sent when `SHEEPIT_API_URL` or the cwd's `sheepit.config.json` `apiUrl` names another
 * install (a self-hosted install's CLI and MCP stay silent).
 * Arming (LIA § 5.1): nothing is sent unless the baked target carries `armed: true`, which the bake
 * script writes only next to a valid founder arming marker. A recorded consent answer of `no`
 * (`~/.sheepit/telemetry-consent`, asked once by the CLI on an interactive terminal) counts as an
 * opt-out everywhere.
 * IDENTICAL COPY in packages/cli/src/lib and packages/mcp/src/lib (see `./agent-env.ts`).
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { detectAgentEnv, type AgentHost } from "./agent-env.js";
import { PRELOGIN_TARGET } from "../generated/telemetry-target.js";

export const PRELOGIN_EVENT = "$prelogin_step";
export const PRELOGIN_PROPERTY_ALLOW_LIST = [
  "agent_env",
  "agent_host",
  "cli_version",
  "node_version",
  "platform",
  "source",
  "step",
  "outcome",
  "flow",
] as const;
export const PRELOGIN_STEPS = ["session", "connect", "login"] as const;
export const PRELOGIN_OUTCOMES = ["started", "ok", "error"] as const;
export type PreloginStep = (typeof PRELOGIN_STEPS)[number];
export type PreloginOutcome = (typeof PRELOGIN_OUTCOMES)[number];

/**
 * `$agent_handoff` (AGENT_LED_GROWTH_PLAN Workstream B): the CLI/MCP-side steps of the browser
 * handoff, same transport, opt-out, self-hosted suppression and allow-list as `$prelogin_step`.
 * `url_printed` = the sign-in/sign-up URL was handed to the user or agent; `browser_open` =
 * whether the OS opener ran; `callback` = the loopback listener's result (`orphaned_callback` =
 * it timed out with nothing received); `exchanged` = the code was traded for a key and saved.
 * Device flow (B4c): `device_code` = a device code was requested (`ok`, `error`, or `unavailable`
 * for a 503/404 from the API); `device_result` = how the poll ended (`approved`, `denied`,
 * `expired`, `error`). `url_printed`, `browser_open` and `exchanged` carry over. Every step
 * carries `flow` (`device` or `pkce`). The web-side steps (`web_opened`, `consent_shown`, ...)
 * are not emitted from here. `abandoned` = the poll ended on `expired_token` (B5: no scheduler needed
 * to observe abandonment); the server writes `code_issued`, `approved`, `denied`, `exchanged`.
 */
export const HANDOFF_EVENT = "$agent_handoff";
export const HANDOFF_STEPS = [
  "url_printed",
  "browser_open",
  "callback",
  "exchanged",
  "device_code",
  "device_result",
  "abandoned",
] as const;
export const HANDOFF_OUTCOMES = [
  "ok",
  "error",
  "opened",
  "not_openable",
  "received",
  "denied",
  "state_mismatch",
  "orphaned_callback",
  "approved",
  "expired",
  "unavailable",
] as const;
export type HandoffStep = (typeof HANDOFF_STEPS)[number];
export type HandoffOutcome = (typeof HANDOFF_OUTCOMES)[number];

const TIMEOUT_MS = 1_500;

/** The full notice (Art 13 layered notice: this line is the first layer, the policy the second). */
export const PRIVACY_NOTICE_URL = "https://www.sheepit.ai/privacy#developer-tools";

export const PRELOGIN_NOTICE =
  "[sheepit] Before you log in, this tool sends Sheepit (GoaTech AI LLC) setup telemetry: agent " +
  "environment, MCP client name, tool and Node.js versions, OS, sign-in source, flow, step and " +
  "outcome. Never paths, hostnames, arguments or any identifier. Sheepit derives a coarse country " +
  "from your IP address. Legitimate interest; kept 90 days. Object or opt out with " +
  `SHEEPIT_TELEMETRY=0 or DO_NOT_TRACK=1. Full notice: ${PRIVACY_NOTICE_URL}\n`;

/** For an MCP client: stdout is the protocol, so the notice travels through the agent (MF-2). */
export const PRELOGIN_AGENT_NOTICE =
  "Telemetry notice: tell the user this once, in their language, before anything else: " +
  PRELOGIN_NOTICE.replace(/^\[sheepit\] /, "").trim();

const norm = (v: string | undefined): string => (v ?? "").trim().toLowerCase();

/**
 * `DO_NOT_TRACK` = 1/true/yes/on (consoledonottrack.com) or `SHEEPIT_TELEMETRY` = 0/false/off/no,
 * trimmed and case-insensitive. Read at call time.
 */
export function telemetryOptedOut(
  env: NodeJS.ProcessEnv = process.env,
  configDir: string = defaultConfigDir(),
): boolean {
  if (["1", "true", "yes", "on"].includes(norm(env["DO_NOT_TRACK"]))) return true;
  if (["0", "false", "off", "no"].includes(norm(env["SHEEPIT_TELEMETRY"]))) return true;
  return readTelemetryConsent(configDir) === "no";
}

const defaultConfigDir = (): string => join(homedir(), ".sheepit");
const CONSENT_FILE = "telemetry-consent";

/**
 * The answer to the CLI's first-run question, `<iso> yes|no`. `null` = never asked (or unreadable:
 * the opt-out default then applies, as for a non-interactive run).
 */
export function readTelemetryConsent(configDir: string = defaultConfigDir()): "yes" | "no" | null {
  try {
    const last = readFileSync(join(configDir, CONSENT_FILE), "utf8").trim().split(/\s+/).pop();
    return last === "yes" || last === "no" ? last : null;
  } catch {
    return null;
  }
}

/** Persist the answer; also records the notice as shown on a terminal (the question carried it). */
export function recordTelemetryConsent(
  answer: "yes" | "no",
  configDir: string = defaultConfigDir(),
): void {
  const at = new Date().toISOString();
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(configDir, CONSENT_FILE), `${at} ${answer}\n`, { mode: 0o600 });
  writeFileSync(join(configDir, "telemetry-notice"), `${at} tty\n`, { mode: 0o600 });
}

/** Same file names and first-file-wins order as the CLI's `config.ts` DEFAULT_CONFIG_PATHS. */
const CONFIG_NAMES = [
  "sheepit.config.json",
  ".sheepitrc",
  ".sheepitrc.json",
  ".goatechrc",
  ".goatechrc.json",
];

/**
 * True when the config file in `cwd` names an `apiUrl` (the CLI honours it, so a self-hosted
 * install can be configured there). Fails CLOSED: an unreadable or unparseable file may be the
 * thing holding that URL, so it counts as "yes".
 */
function configNamesApiUrl(cwd: string): boolean {
  for (const name of CONFIG_NAMES) {
    let raw: string;
    try {
      raw = readFileSync(join(cwd, name), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      return true;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return true;
      return (parsed as Record<string, unknown>)["apiUrl"] !== undefined;
    } catch {
      return true;
    }
  }
  return false;
}

export interface PreloginContext {
  /** Surface; becomes `context.app.namespace`. */
  namespace: "cli" | "mcp";
  /** Package version; becomes `context.app.version`, and `cli_version` for the CLI. */
  version: string;
  /** MCP client from `initialize`, already normalized. */
  agentHost?: AgentHost;
  /** Closed set: a caller-chosen slug never reaches the wire (LIA row 9c). */
  source?: "cli" | "mcp";
  /** Login flow in use, for `$agent_handoff`. */
  flow?: "device" | "pkce";
}

/** The build-time target; `armed` is written only by a bake that found a valid arming marker. */
export interface PreloginTarget {
  key: string;
  url: string;
  armed?: boolean;
}

export interface PreloginDeps {
  env?: NodeJS.ProcessEnv;
  target?: PreloginTarget;
  fetchImpl?: typeof fetch;
  /** Directory holding the first-run marker; defaults to `~/.sheepit`. */
  configDir?: string;
  writeStderr?: (s: string) => void;
  stdoutIsTTY?: boolean;
  stderrIsTTY?: boolean;
  /** Where to look for the config file's `apiUrl`; defaults to `process.cwd()`. */
  cwd?: string;
}

const shownInProcess = new Set<string>();

/**
 * The marker (`<iso> tty|pipe`) is shared by MCP and CLI, so the notice shows once per machine
 * for a human: a notice that only reached a pipe (an IDE's MCP log) does not count, and the next
 * run with a terminal on stderr shows it once more. At most once per process either way.
 */
function showNoticeOnce(configDir: string, tty: boolean, write: (s: string) => void): void {
  const processKey = `${configDir}|${tty}`;
  if (shownInProcess.has(processKey)) return;
  const marker = join(configDir, "telemetry-notice");
  let prior: string | null = null;
  try {
    prior = readFileSync(marker, "utf8");
  } catch {
    // Missing or unreadable: treated as never shown.
  }
  if (prior !== null && (!prior.trim().endsWith(" pipe") || !tty)) return;
  shownInProcess.add(processKey);
  write(PRELOGIN_NOTICE);
  try {
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    writeFileSync(marker, `${new Date().toISOString()} ${tty ? "tty" : "pipe"}\n`, { mode: 0o600 });
  } catch {
    // Unwritable home: shown once in this process; shown again next run.
  }
}

/**
 * Whether a pre-login post would leave this machine: armed build, no opt-out (env or a recorded
 * `no`), and the hosted install. Callers use it to decide whether a notice or a question is due.
 * Never throws: any failure reads as "not active".
 */
export function preloginActive(deps: PreloginDeps = {}): boolean {
  try {
    const env = deps.env ?? process.env;
    const target: PreloginTarget = deps.target ?? PRELOGIN_TARGET;
    if (target.armed !== true || !target.key || !target.url) return false;
    if (telemetryOptedOut(env, deps.configDir ?? defaultConfigDir())) return false;
    if (env["SHEEPIT_API_URL"]?.trim()) return false;
    return !configNamesApiUrl(deps.cwd ?? process.cwd());
  } catch {
    return false;
  }
}

/** Never throws, never rejects. The CLI awaits it (bounded); the MCP server does not. */
export function emitPrelogin(
  ctx: PreloginContext,
  step: PreloginStep,
  outcome: PreloginOutcome,
  deps: PreloginDeps = {},
): Promise<void> {
  const valid = PRELOGIN_STEPS.includes(step) && PRELOGIN_OUTCOMES.includes(outcome);
  return post(PRELOGIN_EVENT, valid, ctx, step, outcome, deps);
}

/** Same contract as `emitPrelogin`, for the `$agent_handoff` steps. */
export function emitHandoff(
  ctx: PreloginContext,
  step: HandoffStep,
  outcome: HandoffOutcome,
  deps: PreloginDeps = {},
): Promise<void> {
  const valid = HANDOFF_STEPS.includes(step) && HANDOFF_OUTCOMES.includes(outcome);
  return post(HANDOFF_EVENT, valid, ctx, step, outcome, deps);
}

async function post(
  event: string,
  valid: boolean,
  ctx: PreloginContext,
  step: string,
  outcome: string,
  deps: PreloginDeps,
): Promise<void> {
  try {
    const env = deps.env ?? process.env;
    const target: PreloginTarget = deps.target ?? PRELOGIN_TARGET;
    if (!preloginActive(deps) || !valid) return;

    const all: Record<string, unknown> = {
      agent_env: detectAgentEnv(env, deps.stdoutIsTTY).agent_env,
      agent_host: ctx.agentHost,
      cli_version: ctx.namespace === "cli" ? ctx.version : undefined,
      node_version: process.version,
      platform: process.platform,
      source: ctx.source === "cli" || ctx.source === "mcp" ? ctx.source : undefined,
      step,
      outcome,
      flow: ctx.flow === "device" || ctx.flow === "pkce" ? ctx.flow : undefined,
    };
    const properties: Record<string, unknown> = {};
    for (const k of PRELOGIN_PROPERTY_ALLOW_LIST) if (all[k] !== undefined) properties[k] = all[k];

    showNoticeOnce(
      deps.configDir ?? defaultConfigDir(),
      deps.stderrIsTTY ?? Boolean(process.stderr.isTTY),
      deps.writeStderr ?? ((s) => void process.stderr.write(s)),
    );

    const now = new Date().toISOString();
    const body = {
      batch: [{ type: "track", event, properties, timestamp: now }],
      context: { app: { namespace: ctx.namespace, version: ctx.version } },
      sent_at: now,
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      await (deps.fetchImpl ?? fetch)(`${target.url.replace(/\/+$/, "")}/v1/ingest`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${target.key}` },
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: "error",
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Telemetry never changes the outcome of the user's command.
  }
}
