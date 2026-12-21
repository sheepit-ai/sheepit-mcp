/**
 * Unconfigured mode: the MCP server started with no credentials yet (`NoCredentialsError`).
 * It advertises only the static tools (`sheepit_help`, `sheepit_quickstart`) plus
 * `sheepit_connect`; every credentialed tool answers a typed NOT_CONFIGURED result instead of
 * the process exiting. Malformed credentials are NOT this mode and still exit 2 (server.ts).
 * No API key means no customer-project telemetry; the only emit is the coarse opt-out
 * `$prelogin_step` (see `./prelogin-telemetry.ts`).
 */

import { z } from "zod";
import type { ApiClient } from "./api-client.js";
import { resolveCredentials, MissingCredentialsError, NoCredentialsError } from "./credentials.js";
import { createEnvironmentResolver } from "./environments.js";
import { DISCOVERY_TOOL_NAMES } from "./lazy-tools.js";
import { sandboxSignals, type SandboxSignal } from "./login-environment.js";
import { DOCS_SITE_URL } from "./sdk-versions.js";
import { defineTool, type Tool, type ToolHandlerResult } from "../tools/define.js";
import { buildHelpTools } from "../tools/help.js";
import { buildAllTools } from "../tools/registry.js";
import { withAnnotations } from "../tools/tool-annotations.js";

export const CONNECT_TOOL_NAME = "sheepit_connect";
/** `--source mcp` stamps the minted key `mcp` (API `oauth.ts`), not `cli`. The bare browser-callback
 *  form: kept as the `login_command` field and offered only beside the device command; every
 *  recommendation is `DEVICE_LOGIN_COMMAND`, because this server and the CLI version independently
 *  and an older CLI opens a page on the desktop of whatever runs it. */
export const LOGIN_COMMAND = "npx @sheepit-ai/cli login --source mcp";
/** Device-code login (RFC 8628) for an agent that must relay the URL to a human. `--no-input` is
 *  load-bearing: without it `login --device` opens the approval page on this machine's desktop,
 *  where approving it mints a key for whatever started the run. */
export const DEVICE_LOGIN_COMMAND = "npx @sheepit-ai/cli login --device --no-input --source mcp";

/** Typed result for a credentialed tool called before login. Facts only. */
export function notConnectedResult(toolName: string): ToolHandlerResult {
  const error = {
    code: "NOT_CONFIGURED",
    message: `${toolName} needs Sheepit credentials, and none are loaded in this session.`,
    remedy: `Call ${CONNECT_TOOL_NAME} for the sign-up URL and the login command.`,
  };
  return {
    content: [{ type: "text", text: `${error.code}: ${error.message} ${error.remedy}` }],
    structuredContent: { error },
    isError: true,
  };
}

export function buildConnectTool(
  resolve: typeof resolveCredentials = resolveCredentials,
  /** Called when the sign-up URL and login command were handed out (`$agent_handoff url_printed`). */
  onUrlIssued: () => void = () => {},
  /** Remote / sandboxed-environment signals; read per call. */
  signals: () => SandboxSignal[] = () => sandboxSignals(),
): Tool {
  return defineTool({
    name: CONNECT_TOOL_NAME,
    title: "Connect to Sheepit",
    description:
      "Reports whether this session has Sheepit credentials and, when it has none, returns the " +
      "sign-up URL and the login command. Call it when another tool answers NOT_CONFIGURED, " +
      "or when the user wants to start using Sheepit. Takes no arguments and changes nothing.",
    annotations: { title: "Connect to Sheepit", readOnlyHint: true, openWorldHint: false },
    inputSchema: z.object({}).strict(),
    async handler() {
      try {
        const creds = await resolve();
        const text =
          `Credentials found for profile "${creds.profileName}". ` +
          "This server loads credentials at start; restart it to enable the credentialed tools.";
        return {
          content: [{ type: "text", text }],
          structuredContent: { connected: false, credentials_found: true, restart_required: true },
        };
      } catch (err) {
        if (!(err instanceof MissingCredentialsError)) throw err;
        const signupUrl = `${DOCS_SITE_URL}/signup?source=mcp`;
        const env = signals();
        const remote = env.length > 0;
        const text = [
          err instanceof NoCredentialsError
            ? "Not connected: no Sheepit credentials found."
            : `Not connected: credentials are present but unusable. ${err.message}`,
          `Sign up: ${signupUrl}`,
          ...(remote
            ? [
                `Environment signals: ${env.join(", ")}.`,
                `Log in with a device code, which needs no browser on this machine: ${DEVICE_LOGIN_COMMAND}`,
                "It prints a URL and a code to open in any browser; add --json for one JSON event per line.",
                `Browser-callback login, for a machine with a local browser: ${LOGIN_COMMAND}`,
              ]
            : [
                `Log in: ${DEVICE_LOGIN_COMMAND}`,
                "It prints a URL and a code for a person to approve in a browser, and opens nothing here.",
              ]),
          "After login finishes, restart this MCP server.",
        ].join("\n");
        onUrlIssued();
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            connected: false,
            credentials_found: false,
            signup_url: signupUrl,
            login_command: LOGIN_COMMAND,
            recommended_login_command: DEVICE_LOGIN_COMMAND,
            environment_signals: env,
            restart_required: true,
          },
        };
      }
    },
  });
}

/** Advertised tools + the names of every credentialed tool (so a real-but-credentialed name
 *  answers NOT_CONFIGURED while a made-up name stays `unknown_tool`). */
export function buildUnconfigured(onUrlIssued?: () => void): {
  tools: Tool[];
  credentialedNames: ReadonlySet<string>;
} {
  const unreachable = new Proxy({} as ApiClient, {
    get: () => () => Promise.reject(new Error("unconfigured")),
  });
  const tools = withAnnotations([
    ...buildHelpTools(),
    buildConnectTool(resolveCredentials, onUrlIssued),
  ]);
  const staticNames = new Set(tools.map((t) => t.name));
  const all = buildAllTools({
    api: unreachable,
    environments: createEnvironmentResolver(unreachable, {
      sticky: async () => ({ kind: "none" }),
    }),
    profileName: undefined,
    mcpVersion: "unconfigured",
  });
  const names = [...all.map((t) => t.name), ...DISCOVERY_TOOL_NAMES];
  return { tools, credentialedNames: new Set(names.filter((n) => !staticNames.has(n))) };
}
