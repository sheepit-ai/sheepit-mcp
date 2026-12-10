/**
 * The stdio MCP server lifecycle (`runServer`). Split out of `index.ts` so tests can drive it
 * over an in-memory transport; `index.ts` only parses the CLI command.
 * Unconfigured mode (no credentials yet): see `./lib/unconfigured.ts`.
 */

import { stderr, exit, platform as nodePlatform, version as nodeVersion } from "node:process";
import { createHash, randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { zodToJsonSchema } from "zod-to-json-schema";
import {
  resolveCredentials,
  type ResolvedCredential,
  readStickyEnvironment,
  MissingCredentialsError,
  NoCredentialsError,
} from "./lib/credentials.js";
import { ApiError, createApiClient, recoveryHint } from "./lib/api-client.js";
import { conflictExisting, safeErrorCode } from "./lib/conflict-existing.js";
import { createEnvironmentResolver } from "./lib/environments.js";
import { VERSION } from "./generated/build-meta.js";
import { wrapUntrusted } from "./lib/untrust.js";
import {
  classifyError,
  toolResultErrorCode,
  trackTelemetry,
  type TrackEventInput,
} from "./lib/track.js";
import { buildDiscoveryTools } from "./tools/discovery.js";
import { buildAllTools } from "./tools/registry.js";
import { lazyToolsEnabled, selectAdvertisedTools } from "./lib/lazy-tools.js";
import { SERVER_INSTRUCTIONS } from "./instructions.js";
import type { Tool } from "./tools/define.js";
import { buildUnconfigured, notConnectedResult, CONNECT_TOOL_NAME } from "./lib/unconfigured.js";
import { normalizeAgentHost, sanitizeClientVersion } from "./lib/agent-env.js";
import {
  emitHandoff,
  emitPrelogin,
  PRELOGIN_AGENT_NOTICE,
  preloginActive,
  type PreloginStep,
} from "./lib/prelogin-telemetry.js";

/** Appended to the server instructions when on-demand tool loading is on, so
 *  the agent knows the listed tools are a core subset and how to reach the rest. */
const LAZY_TOOLS_INSTRUCTIONS =
  "\n\nTool discovery: only a core set of tools is listed upfront. If you need " +
  "something not listed (dashboards, widgets, releases, user groups, campaign " +
  "management), call search_tools(query) to find it, then " +
  "load_tool(name) to get its input schema, then call that tool directly by name.";

/** Threshold for the `dead` flag on `$mcp_session_ended`. A session that
 *  was open this long with zero tool calls is the failure mode the
 *  alert pipeline cares about. Single source of truth — the API-side
 *  scheduler re-asserts this in its candidate query. */
const DEAD_SESSION_MS = 60_000;

/** Appended when the server runs in unconfigured mode (no credentials yet). */
const UNCONFIGURED_INSTRUCTIONS =
  "\n\nThis session has no Sheepit credentials yet, so only sheepit_help, sheepit_quickstart " +
  "and sheepit_connect work. Call sheepit_connect for the sign-up URL and the login command.";

/** `transport` is injectable for tests; production uses stdio. */
export async function runServer(opts: { transport?: Transport } = {}): Promise<void> {
  let creds: ResolvedCredential | null = null;
  try {
    creds = await resolveCredentials();
  } catch (err) {
    if (err instanceof NoCredentialsError) {
      // Unconfigured mode: keep serving the static tools. Real misconfiguration stays loud.
      stderr.write(`[sheepit-mcp] ${err.message}\nStarting without credentials.\n`);
    } else if (err instanceof MissingCredentialsError) {
      stderr.write(`[sheepit-mcp] ${err.message}\n`);
      exit(2);
    } else {
      throw err;
    }
  }

  const api = creds ? createApiClient(creds) : null;
  /** No-op without credentials: ingest needs a key. Never throws, never blocks. */
  const track = (input: TrackEventInput): Promise<void> =>
    api ? trackTelemetry(api, input) : Promise.resolve();
  // One directory per process: every environment-taking tool resolves slugs through it. The
  // global sticky environment is read from the profile on every call, not once here.
  let tools: Tool[];
  let discoveryTools: Tool[] = [];
  let credentialedNames: ReadonlySet<string> = new Set();
  if (creds && api) {
    const profileName = creds.profileName;
    const environments = createEnvironmentResolver(api, {
      sticky: () => readStickyEnvironment(profileName),
    });
    tools = buildAllTools({
      api,
      environments,
      profileName: creds.source === "file" ? creds.profileName : undefined,
      mcpVersion: VERSION,
    });
    // Discovery meta-tools introspect the full registry; see below.
    discoveryTools = buildDiscoveryTools({ registry: tools });
  } else {
    ({ tools, credentialedNames } = buildUnconfigured(() => handoffUrlIssued()));
  }
  // Discovery meta-tools (search_tools / load_tool) live in the toolMap so they're always
  // callable, but are only ADVERTISED in lazy mode (see selectAdvertisedTools below).
  const toolMap = new Map([...tools, ...discoveryTools].map((t) => [t.name, t]));
  const lazy = creds !== null && lazyToolsEnabled();
  const advertisedTools = (): Tool[] => selectAdvertisedTools(tools, discoveryTools, lazy);

  // MF-2 (PRELOGIN_TELEMETRY_LIA § 1.6): an IDE-launched server's stderr is a log nobody reads, and
  // stdout is the protocol, so an MCP-only user would never see the notice. When this session can
  // send pre-login telemetry, the notice rides in the `initialize` result's instructions (which the
  // client receives before `notifications/initialized`, i.e. before the first event) and once in
  // the first unconfigured tool result, both addressed to the agent to relay. Inert when unarmed.
  const telemetryNotice = !creds && preloginActive();
  let noticeRelayed = false;
  /** The first tool result of an unconfigured session carries the notice once. A copy: a handler
   *  may return a shared object. */
  const withNotice = <R extends { content?: unknown }>(result: R): R => {
    if (!telemetryNotice || noticeRelayed || !Array.isArray(result.content)) return result;
    noticeRelayed = true;
    return {
      ...result,
      content: [...(result.content as unknown[]), { type: "text", text: PRELOGIN_AGENT_NOTICE }],
    };
  };
  const server = new Server(
    { name: "sheepit-mcp", version: VERSION },
    {
      capabilities: { tools: {} },
      instructions: !creds
        ? SERVER_INSTRUCTIONS +
          UNCONFIGURED_INSTRUCTIONS +
          (telemetryNotice ? `\n\n${PRELOGIN_AGENT_NOTICE}` : "")
        : lazy
          ? SERVER_INSTRUCTIONS + LAZY_TOOLS_INSTRUCTIONS
          : SERVER_INSTRUCTIONS,
    },
  );

  // Session-scoped state. `sessionId` joins lifecycle events to the
  // tool-invocation events that fire inside the same session — so a
  // single dead session looks like one `$mcp_session_started` →
  // `$mcp_session_ended` pair with `tool_calls_count: 0`, no
  // `$mcp_tool_invoked` rows in between, on a shared sessionId.
  const sessionId = randomUUID();
  const sessionStartedAtMs = Date.now();
  let toolCallsCount = 0;
  let toolsListedCount = 0;
  let lifecycleEnded = false;

  // Hashed profile so the row is correlatable across this user's own
  // sessions without leaking their human-chosen profile label
  // ("my-project", "client-acme", etc.) into the customer's
  // events_raw — which they can read in their own dashboards. 8 hex
  // chars = 32 bits of entropy, enough to disambiguate within one
  // user's profile set without being reverse-able.
  const profileHash = createHash("sha256")
    .update(creds?.profileName ?? "")
    .digest("hex")
    .slice(0, 8);

  /** MCP client from the `initialize` request: a bounded enum (+ a version-shaped string), never the raw name. */
  const clientProps = (): Record<string, unknown> => {
    const info = server.getClientVersion();
    const name = normalizeAgentHost(info?.name);
    const version = sanitizeClientVersion(info?.version);
    return {
      ...(name ? { mcp_client_name: name } : {}),
      ...(version ? { mcp_client_version: version } : {}),
    };
  };
  /** Pre-login emit (own project, opt-out): only in unconfigured sessions. Fire-and-forget. */
  const prelogin = (step: PreloginStep, outcome: "started"): void => {
    if (creds) return;
    void emitPrelogin(
      {
        namespace: "mcp",
        version: VERSION,
        agentHost: normalizeAgentHost(server.getClientVersion()?.name),
      },
      step,
      outcome,
    );
  };

  /** `$agent_handoff url_printed`: `sheepit_connect` handed out the sign-up URL + login command. */
  const handoffUrlIssued = (): void => {
    if (creds) return;
    void emitHandoff(
      {
        namespace: "mcp",
        version: VERSION,
        agentHost: normalizeAgentHost(server.getClientVersion()?.name),
        source: "mcp",
      },
      "url_printed",
      "ok",
    );
  };

  /** Properties common to every session-scoped emit. */
  const sessionProps = (): Record<string, unknown> => ({
    ...clientProps(),
    session_id: sessionId,
    profile_hash: profileHash,
    project_slug: creds?.projectSlug ?? null,
    tool_count: tools.length,
    node_version: nodeVersion,
    platform: nodePlatform,
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    toolsListedCount += 1;
    const advertised = advertisedTools().map((t) => ({
      name: t.name,
      title: t.title,
      ...(t.annotations ? { annotations: t.annotations } : {}),
      description: t.description,
      inputSchema: zodToJsonSchema(t.inputSchema, { target: "openApi3" }) as Record<
        string,
        unknown
      >,
    }));
    void track({
      event: "$mcp_tools_listed",
      properties: {
        ...sessionProps(),
        // Per-call ordinal — distinguishes "first list (discovery)" from
        // "later refreshes". Most healthy sessions list exactly once.
        listed_count: toolsListedCount,
        // On-demand-loading measurement (HARNESS_PLAN § B): the before/after
        // the eager-vs-lazy decision is made on. `schema_bytes` is the size of
        // the advertised tool schemas — the per-session context tax.
        lazy,
        advertised_count: advertised.length,
        schema_bytes: JSON.stringify(advertised).length,
      },
      namespace: "mcp",
      version: VERSION,
    });
    return { tools: advertised };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const startedAt = Date.now();
    const toolName = req.params.name;
    toolCallsCount += 1;
    /** Fire-and-forget telemetry helper. Promises returned by
     *  `trackTelemetry` are intentionally not awaited so the user-facing
     *  response isn't blocked on our own ingest call. */
    const emit = (success: boolean, errorCode?: string): void => {
      void track({
        event: "$mcp_tool_invoked",
        properties: {
          ...sessionProps(),
          tool_name: toolName,
          success,
          duration_ms: Date.now() - startedAt,
          ...(errorCode ? { error_code: errorCode } : {}),
        },
        namespace: "mcp",
        version: VERSION,
      });
    };

    if (!creds && toolName === CONNECT_TOOL_NAME) prelogin("connect", "started");
    if (!creds && credentialedNames.has(toolName)) {
      return withNotice(notConnectedResult(toolName)) as never;
    }
    const tool = toolMap.get(toolName);
    if (!tool) {
      emit(false, "unknown_tool");
      return {
        content: [{ type: "text", text: `Unknown tool: ${toolName}` }],
        isError: true,
      } as never;
    }
    const parsed = tool.inputSchema.safeParse(req.params.arguments ?? {});
    if (!parsed.success) {
      emit(false, "invalid_arguments");
      // Zod issue messages can echo received literal values verbatim
      // (`Expected string, received "..."`). Wrap with sentinel
      // markers so a hostile input arg containing prompt-injection
      // text cannot escape into the host context.
      const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      return {
        content: [{ type: "text", text: `Invalid arguments: ${wrapUntrusted(msg, 1000)}` }],
        isError: true,
      } as never;
    }
    try {
      const result = await tool.handler(parsed.data);
      const errorCode = toolResultErrorCode(result);
      emit(errorCode === undefined, errorCode);
      // The SDK's stricter ServerResult union includes optional `task`
      // shapes we don't emit in v1; our `{content, structuredContent,
      // isError}` shape is wire-compatible with the basic CallToolResult.
      return withNotice(result) as never;
    } catch (err) {
      emit(false, classifyError(err));
      // API + Zod error messages routinely echo customer-controlled input
      // (duplicate-key responses, validation failures). Treat them as
      // untrusted at the boundary.
      if (err instanceof ApiError) {
        // Append a recovery hint per HTTP status + code so the LLM has a
        // next-action to suggest instead of merely re-narrating the
        // failure. Bare 4xx with no hint still works.
        const hint = recoveryHint(err.status, err.code, err.message, err.shareAboveRejected);
        const conflict = conflictExisting(err.status, err.extra);
        return {
          content: [
            {
              type: "text",
              text:
                `Sheepit API error (${err.status} ${safeErrorCode(err.code)}): ` +
                wrapUntrusted(err.message, 1000) +
                (conflict ? `\n\n${conflict.text}` : "") +
                (hint ? `\n\n${hint}` : ""),
            },
          ],
          ...(conflict
            ? {
                structuredContent: {
                  error: {
                    status: err.status,
                    code: safeErrorCode(err.code),
                    existing: conflict.existing,
                    truncated: conflict.truncated,
                  },
                },
              }
            : {}),
          isError: true,
        } as never;
      }
      return {
        content: [
          { type: "text", text: `Tool failure: ${wrapUntrusted((err as Error).message, 1000)}` },
        ],
        isError: true,
      } as never;
    }
  });

  /**
   * Best-effort emit of `$mcp_session_ended`. Called from every plausible
   * shutdown path (transport close, server close, SIGINT, SIGTERM,
   * uncaughtException) so we still get a row when the host kills the
   * process before the SDK cleanly tears the transport down.
   *
   * Returns the in-flight ingest promise so callers that need to block
   * for it (signal handlers) can race it against a deadline. Idempotent
   * via `lifecycleEnded`: subsequent calls return a resolved promise
   * without re-firing the post — the first emit's `reason` wins.
   */
  const emitSessionEnded = (reason: string): Promise<void> => {
    if (lifecycleEnded) return Promise.resolve();
    lifecycleEnded = true;
    return track({
      event: "$mcp_session_ended",
      properties: {
        ...sessionProps(),
        duration_ms: Date.now() - sessionStartedAtMs,
        tool_calls_count: toolCallsCount,
        tools_listed_count: toolsListedCount,
        // `dead` is the headline boolean for the dead-session detector:
        // session was open >DEAD_SESSION_MS with zero tool calls.
        // Stamped at the source (not in the scheduler) so the row is
        // self-describing. NOTE: client-asserted, informational only —
        // the API-side dead-session alerter independently re-validates
        // duration_ms + tool_calls_count and doesn't trust this flag.
        dead: toolCallsCount === 0 && Date.now() - sessionStartedAtMs > DEAD_SESSION_MS,
        reason,
      },
      namespace: "mcp",
      version: VERSION,
    });
  };

  const transport = opts.transport ?? new StdioServerTransport();
  // Hook close BEFORE connect so an immediate-close transport (broken
  // pipe, host EOF on attach) still fires `_session_ended`. Both
  // handlers go through `emitSessionEnded`, which is idempotent.
  transport.onclose = () => {
    void emitSessionEnded("transport_closed");
  };
  server.onclose = () => {
    void emitSessionEnded("server_closed");
  };

  // `clientInfo` only exists once the host's `initialize` arrives, so the started event is
  // emitted then (not at connect). A connection that never initializes emits no started row.
  let sessionStartedEmitted = false;
  server.oninitialized = () => {
    // A host that re-sends `initialized` must not write a second started row.
    if (sessionStartedEmitted) return;
    sessionStartedEmitted = true;
    void track({
      event: "$mcp_session_started",
      properties: sessionProps(),
      namespace: "mcp",
      version: VERSION,
    });
    prelogin("session", "started");
  };
  await server.connect(transport);

  // Process-exit fallbacks. Stdio MCP servers usually die from stdin
  // EOF (host disconnected) which fires `transport.onclose` reliably,
  // but a SIGTERM from a host that wraps us (Claude Desktop on quit)
  // doesn't always reach the transport before the process is torn
  // down. Race the telemetry post against a 2s deadline, then exit
  // with the POSIX-conventional `128 + signo` so wrappers + shells
  // see the right termination code. `lifecycleEnded` keeps this
  // safe to call multiple times.
  const exitOnSignal = async (sig: "SIGINT" | "SIGTERM"): Promise<void> => {
    const signo = sig === "SIGINT" ? 2 : 15;
    try {
      await Promise.race([
        emitSessionEnded(sig.toLowerCase()),
        new Promise<void>((resolve) => setTimeout(resolve, 2_000).unref()),
      ]);
    } catch {
      // trackTelemetry already swallows; this catch is belt-and-braces
      // so a future change to it can't crash the shutdown path.
    }
    exit(128 + signo);
  };
  // Process-level handlers are for the real stdio process only; an injected (test) transport
  // must not leave listeners on the shared test process.
  if (!opts.transport) {
    process.once("SIGINT", () => {
      void exitOnSignal("SIGINT");
    });
    process.once("SIGTERM", () => {
      void exitOnSignal("SIGTERM");
    });
    // Uncaught crash — let the host see a non-zero exit code (Node's
    // default for unhandled exceptions is 1) but emit `crashed` first
    // so we can distinguish "user gave up" from "process died".
    process.once("uncaughtException", (err: Error) => {
      void emitSessionEnded("uncaught_exception");
      stderr.write(`[sheepit-mcp] uncaught: ${err.message}\n`);
      setTimeout(() => exit(1), 2_000).unref();
    });
    process.once("unhandledRejection", (reason) => {
      void emitSessionEnded("unhandled_rejection");
      stderr.write(`[sheepit-mcp] unhandled rejection: ${String(reason)}\n`);
      setTimeout(() => exit(1), 2_000).unref();
    });
  }

  const advertisedCount = advertisedTools().length;
  if (!creds) {
    stderr.write(
      `[sheepit-mcp] unconfigured mode — ${tools.length} static tools advertised (session ${sessionId})\n`,
    );
    return;
  }
  stderr.write(
    `[sheepit-mcp] connected as ${creds.profileName}${creds.projectSlug ? ` (project: ${creds.projectSlug})` : ""} — ${tools.length} tools registered${lazy ? `, ${advertisedCount} advertised (on-demand loading on)` : ""} (session ${sessionId})\n`,
  );
}
