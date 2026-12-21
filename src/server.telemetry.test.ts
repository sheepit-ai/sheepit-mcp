import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

vi.mock("./generated/telemetry-target.js", () => ({
  PRELOGIN_TARGET: {
    key: "lp_pub_dog_" + "b".repeat(64),
    url: "https://ingest.example",
    armed: true,
  },
}));
const { runServer } = await import("./server.js");
const { PRELOGIN_AGENT_NOTICE, PRIVACY_NOTICE_URL } = await import("./lib/prelogin-telemetry.js");

let home: string;
const saved = { ...process.env };
interface Post {
  url: string;
  body: { batch: { event: string; properties: Record<string, unknown> }[] };
}
const posts: Post[] = [];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "sheepit-mcp-tel-"));
  process.env["HOME"] = home;
  for (const k of [
    "SHEEPIT_API_KEY",
    "SHEEPIT_API_URL",
    "SHEEPIT_PROFILE",
    "DO_NOT_TRACK",
    "SHEEPIT_TELEMETRY",
  ])
    delete process.env[k];
  posts.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      posts.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200 });
    }),
  );
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  await rm(home, { recursive: true, force: true });
});

async function connect(clientName: string) {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await runServer({ transport: serverT });
  const client = new Client({ name: clientName, version: "4.5.6" });
  await client.connect(clientT);
  return client;
}
const flush = () => new Promise((r) => setTimeout(r, 20));

describe("pre-login telemetry from an unconfigured session", () => {
  it("posts one coarse $prelogin_step with the normalized MCP client, to the baked target only", async () => {
    await connect("claude-code");
    await flush();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe("https://ingest.example/v1/ingest");
    const e = posts[0]!.body.batch[0];
    expect(e.event).toBe("$prelogin_step");
    expect(e.properties).toMatchObject({
      agent_host: "claude_code",
      step: "session",
      outcome: "started",
    });
    expect(JSON.stringify(posts[0]!.body)).not.toContain("4.5.6");
  });

  it("emits a connect step when sheepit_connect is called, and a raw unknown client name never leaves", async () => {
    const client = await connect("weird-client-/Users/me/x");
    await client.callTool({ name: "sheepit_connect", arguments: {} });
    await flush();
    const steps = posts.map((p) => p.body.batch[0].properties.step);
    expect(steps).toEqual(["session", "connect", "url_printed"]);
    expect(JSON.stringify(posts)).not.toContain("/Users/me");
    expect(posts[0]!.body.batch[0].properties.agent_host).toBe("other");
  });

  it("sheepit_connect emits $agent_handoff url_printed with source mcp and the allow-listed props only", async () => {
    const client = await connect("claude-code");
    await client.callTool({ name: "sheepit_connect", arguments: {} });
    await flush();
    const e = posts.map((p) => p.body.batch[0]).find((b) => b.event === "$agent_handoff")!;
    expect(e.properties).toMatchObject({
      agent_host: "claude_code",
      source: "mcp",
      step: "url_printed",
      outcome: "ok",
    });
    expect(Object.keys(e.properties).sort()).toEqual(
      ["agent_env", "agent_host", "node_version", "outcome", "platform", "source", "step"].sort(),
    );
  });

  it("no url_printed when credentials appeared after start (no URL was issued)", async () => {
    const client = await connect("claude-code");
    await mkdir(join(home, ".sheepit"), { recursive: true });
    await writeFile(
      join(home, ".sheepit", "credentials.json"),
      JSON.stringify({
        current: "p",
        profiles: {
          p: { apiKey: "lp_sec_abc_" + "a".repeat(64), apiUrl: "https://api.sheepit.ai" },
        },
      }),
    );
    await client.callTool({ name: "sheepit_connect", arguments: {} });
    await flush();
    expect(posts.some((p) => p.body.batch[0].event === "$agent_handoff")).toBe(false);
  });

  it.each([{ DO_NOT_TRACK: "1" }, { SHEEPIT_TELEMETRY: "0" }])("%o sends nothing", async (env) => {
    Object.assign(process.env, env);
    const client = await connect("claude-code");
    await client.callTool({ name: "sheepit_connect", arguments: {} });
    await flush();
    expect(posts).toEqual([]);
  });

  it("sends nothing when the cwd's sheepit.config.json names a self-hosted apiUrl", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "sheepit-mcp-cwd-"));
    await writeFile(
      join(cwd, "sheepit.config.json"),
      '{"projectSlug":"p","apiUrl":"https://sheepit.acme.internal/api"}',
    );
    const spy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
    try {
      const client = await connect("claude-code");
      await client.callTool({ name: "sheepit_connect", arguments: {} });
      await flush();
      expect(posts).toEqual([]);
    } finally {
      spy.mockRestore();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("a repeated initialized notification does not emit a second session row", async () => {
    const client = await connect("claude-code");
    await client.notification({ method: "notifications/initialized" });
    await flush();
    expect(posts.filter((p) => p.body.batch[0].properties.step === "session")).toHaveLength(1);
  });

  it("a failing post never breaks the session", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("down");
      }),
    );
    const client = await connect("cursor");
    const res = await client.callTool({ name: "sheepit_connect", arguments: {} });
    expect(res.isError).toBeFalsy();
  });
});

describe("MF-2: an MCP-only user is told, through the agent, before the first event", () => {
  it("the initialize instructions carry the notice and its URL", async () => {
    const client = await connect("cursor");
    expect(client.getInstructions()).toContain(PRELOGIN_AGENT_NOTICE);
    expect(client.getInstructions()).toContain(PRIVACY_NOTICE_URL);
  });

  it("the first tool result carries it once; later results do not", async () => {
    const client = await connect("cursor");
    const first = (await client.callTool({ name: "sheepit_connect", arguments: {} })) as {
      content: { text: string }[];
    };
    expect(first.content.at(-1)!.text).toBe(PRELOGIN_AGENT_NOTICE);
    const second = (await client.callTool({ name: "sheepit_connect", arguments: {} })) as {
      content: { text: string }[];
    };
    expect(second.content.map((c) => c.text)).not.toContain(PRELOGIN_AGENT_NOTICE);
  });

  it("an error result also carries it when it is the first result, and uses the one-time relay (kept on purpose: the disclosure must not depend on the first call succeeding)", async () => {
    const client = await connect("cursor");
    const err = (await client.callTool({
      name: "sheepit_connect",
      arguments: { bogus: 1 },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(err.isError).toBe(true);
    expect(err.content[0]!.text).toContain("Invalid arguments");
    expect(err.content.at(-1)!.text).toBe(PRELOGIN_AGENT_NOTICE);
    const next = (await client.callTool({ name: "sheepit_connect", arguments: {} })) as {
      content: { text: string }[];
    };
    expect(next.content.map((c) => c.text)).not.toContain(PRELOGIN_AGENT_NOTICE);
  });

  it("a credentialed tool's NOT_CONFIGURED result carries it when it comes first (review F5)", async () => {
    const client = await connect("cursor");
    const res = (await client.callTool({ name: "flag_list", arguments: {} })) as {
      content: { text: string }[];
    };
    expect(res.content.at(-1)!.text).toBe(PRELOGIN_AGENT_NOTICE);
  });

  it.each([
    ["opted out", { DO_NOT_TRACK: "1" }],
    ["opted out via SHEEPIT_TELEMETRY", { SHEEPIT_TELEMETRY: "0" }],
  ])("no notice when nothing would be sent (%s)", async (_n, env) => {
    Object.assign(process.env, env);
    const client = await connect("cursor");
    expect(client.getInstructions() ?? "").not.toContain(PRELOGIN_AGENT_NOTICE);
  });

  it("no notice when the cwd config names a self-hosted install", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "sheepit-mcp-cwd-"));
    await writeFile(join(cwd, "sheepit.config.json"), '{"apiUrl":"https://sheepit.acme.internal"}');
    const spy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
    try {
      const client = await connect("cursor");
      expect(client.getInstructions() ?? "").not.toContain(PRELOGIN_AGENT_NOTICE);
    } finally {
      spy.mockRestore();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("no notice in a configured session", async () => {
    process.env["SHEEPIT_API_KEY"] = "lp_sec_abc_" + "0".repeat(64);
    process.env["SHEEPIT_API_URL"] = "https://sheepit.acme.internal";
    const client = await connect("cursor");
    expect(client.getInstructions() ?? "").not.toContain(PRELOGIN_AGENT_NOTICE);
  });
});

describe("post-login session events carry the MCP client", () => {
  it("$mcp_session_started has mcp_client_name / mcp_client_version and goes to the customer's host only", async () => {
    process.env["SHEEPIT_API_KEY"] = "lp_sec_abc_" + "0".repeat(64);
    process.env["SHEEPIT_API_URL"] = "https://sheepit.acme.internal";
    await connect("cursor-vscode");
    await flush();
    const started = posts.find((p) => p.body.batch[0].event === "$mcp_session_started");
    expect(started?.body.batch[0].properties).toMatchObject({
      mcp_client_name: "cursor",
      mcp_client_version: "4.5.6",
    });
    expect(posts.every((p) => !p.url.startsWith("https://ingest.example"))).toBe(true);
    expect(posts.some((p) => p.body.batch[0].event === "$prelogin_step")).toBe(false);
  });
});
