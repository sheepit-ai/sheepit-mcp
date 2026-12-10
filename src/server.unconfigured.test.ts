import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { runServer } from "./server.js";

// vitest turns process.exit into a throw carrying the code; that is how exit(2) is observed.
const EXIT_2 = 'process.exit unexpectedly called with "2"';
let home: string;
const saved = { ...process.env };

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "sheepit-mcp-home-"));
  process.env["HOME"] = home;
  process.env["USERPROFILE"] = home;
  delete process.env["SHEEPIT_API_KEY"];
  delete process.env["SHEEPIT_API_URL"];
  delete process.env["SHEEPIT_PROFILE"];
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  await rm(home, { recursive: true, force: true });
});

async function connect() {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await runServer({ transport: serverT });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientT);
  return client;
}

describe("the shipped (unarmed) build: pre-login telemetry is inert (LIA § 5.1)", () => {
  it("an unconfigured session posts nothing and adds no notice", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const { PRELOGIN_TARGET } = await import("./generated/telemetry-target.js");
      if ((PRELOGIN_TARGET as { armed?: boolean }).armed === true) return;
      const client = await connect();
      await client.callTool({ name: "sheepit_connect", arguments: {} });
      await new Promise((r) => setTimeout(r, 20));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(client.getInstructions() ?? "").not.toMatch(/Telemetry notice/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("runServer without credentials (unconfigured mode)", () => {
  it("does not exit and advertises only static tools + sheepit_connect", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit called");
    }) as never);
    const client = await connect();
    const { tools } = await client.listTools();
    expect(exit).not.toHaveBeenCalled();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "sheepit_connect",
      "sheepit_help",
      "sheepit_quickstart",
    ]);
    const connectTool = tools.find((t) => t.name === "sheepit_connect");
    expect(connectTool?.annotations).toMatchObject({ readOnlyHint: true });
    expect(connectTool?.annotations?.title).toBe("Connect to Sheepit");
  });

  it("serves static help without credentials", async () => {
    const client = await connect();
    const res = await client.callTool({
      name: "sheepit_help",
      arguments: { topic: "self_host_install" },
    });
    expect(res.isError).toBeFalsy();
  });

  it("answers credentialed tools with a typed NOT_CONFIGURED result", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "flag_list", arguments: {} });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toMatchObject({
      error: { code: "NOT_CONFIGURED", remedy: expect.stringContaining("sheepit_connect") },
    });
  });

  it("keeps made-up tool names as unknown_tool", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "no_such_tool", arguments: {} });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain("Unknown tool");
  });

  it("sheepit_connect returns the signup URL and login command as facts", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "sheepit_connect", arguments: {} });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({
      connected: false,
      signup_url: "https://www.sheepit.ai/signup?source=mcp",
      login_command: "npx @sheepit-ai/cli login --source mcp",
    });
  });

  it("sheepit_connect recommends the device login, as facts, when the environment is remote", async () => {
    process.env["SSH_TTY"] = "/dev/pts/0";
    const client = await connect();
    const res = await client.callTool({ name: "sheepit_connect", arguments: {} });
    expect(res.structuredContent).toMatchObject({
      login_command: "npx @sheepit-ai/cli login --source mcp",
      recommended_login_command: "npx @sheepit-ai/cli login --device --no-input --source mcp",
      environment_signals: expect.arrayContaining(["ssh"]),
    });
    const text = JSON.stringify(res.content);
    expect(text).toContain("login --device --no-input --source mcp");
    expect(text).toContain("Environment signals:");
  });

  it("sheepit_connect reports found credentials without echoing the key", async () => {
    const client = await connect();
    await mkdir(join(home, ".sheepit"), { recursive: true });
    await writeFile(
      join(home, ".sheepit", "credentials.json"),
      JSON.stringify({
        current: "p",
        profiles: {
          p: { apiKey: "lp_sec_abc_" + "0".repeat(64), apiUrl: "https://api.sheepit.ai" },
        },
      }),
    );
    const res = await client.callTool({ name: "sheepit_connect", arguments: {} });
    expect(res.structuredContent).toMatchObject({
      credentials_found: true,
      restart_required: true,
    });
    expect(JSON.stringify(res)).not.toContain("lp_sec_");
  });
});

describe("runServer with malformed credentials stays loud", () => {
  it("exits 2 when SHEEPIT_API_KEY is set without SHEEPIT_API_URL", async () => {
    process.env["SHEEPIT_API_KEY"] = "lp_sec_abc_" + "0".repeat(64);
    const [, serverT] = InMemoryTransport.createLinkedPair();
    await expect(runServer({ transport: serverT })).rejects.toThrow(EXIT_2);
  });

  it.each(["", "   "])(
    "a blank SHEEPIT_API_KEY (%j) is unset: the server starts unconfigured (F4)",
    async (blank) => {
      process.env["SHEEPIT_API_KEY"] = blank;
      const exit = vi.spyOn(process, "exit").mockImplementation((() => {
        throw new Error("exit called");
      }) as never);
      const client = await connect();
      expect(exit).not.toHaveBeenCalled();
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("sheepit_connect");
    },
  );

  it("exits 2 when SHEEPIT_API_URL is set without a key and there is no file", async () => {
    process.env["SHEEPIT_API_URL"] = "https://sheepit.acme.internal/api";
    const [, serverT] = InMemoryTransport.createLinkedPair();
    await expect(runServer({ transport: serverT })).rejects.toThrow(EXIT_2);
  });

  it("exits 2 when credentials.json is unparseable", async () => {
    await mkdir(join(home, ".sheepit"), { recursive: true });
    await writeFile(join(home, ".sheepit", "credentials.json"), "{not json");
    const [, serverT] = InMemoryTransport.createLinkedPair();
    await expect(runServer({ transport: serverT })).rejects.toThrow(EXIT_2);
  });

  it("exits 2 when a profile exists but none is selected", async () => {
    await mkdir(join(home, ".sheepit"), { recursive: true });
    await writeFile(
      join(home, ".sheepit", "credentials.json"),
      JSON.stringify({
        profiles: {
          p: { apiKey: "lp_sec_abc_" + "0".repeat(64), apiUrl: "https://api.sheepit.ai" },
        },
      }),
    );
    const [, serverT] = InMemoryTransport.createLinkedPair();
    await expect(runServer({ transport: serverT })).rejects.toThrow(EXIT_2);
  });

  it("exits 2 when SHEEPIT_PROFILE names a profile and there is no file", async () => {
    process.env["SHEEPIT_PROFILE"] = "missing";
    const [, serverT] = InMemoryTransport.createLinkedPair();
    await expect(runServer({ transport: serverT })).rejects.toThrow(EXIT_2);
  });

  it("exits 2 when the selected profile is incomplete", async () => {
    await mkdir(join(home, ".sheepit"), { recursive: true });
    await writeFile(
      join(home, ".sheepit", "credentials.json"),
      JSON.stringify({ current: "p", profiles: { p: { apiKey: "x" } } }),
    );
    const [, serverT] = InMemoryTransport.createLinkedPair();
    await expect(runServer({ transport: serverT })).rejects.toThrow(EXIT_2);
  });
});
