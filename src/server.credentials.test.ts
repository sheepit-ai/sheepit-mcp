import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { runServer } from "./server.js";

/**
 * MCP-STALE-PROFILE-ERR: a network error names the active profile, its file and the exact
 * re-login command; a credentials file changed after start makes API tools ask for a restart.
 * Neither ever echoes a key, a URL's userinfo or its query.
 */

const KEY_A = "lp_sec_alpha_SECRETKEYAAAA1111";
const KEY_B = "lp_sec_bravo_SECRETKEYBBBB2222";
const QUERY_SECRET = "QSECRETtoken9999";

let home: string;
let credsPath: string;
const saved = { ...process.env };

async function writeCreds(doc: unknown): Promise<void> {
  await mkdir(join(home, ".sheepit"), { recursive: true });
  await writeFile(credsPath, JSON.stringify(doc, null, 2));
}

function textOf(res: unknown): string {
  const content = (res as { content?: { type: string; text?: string }[] }).content ?? [];
  return content.map((c) => c.text ?? "").join("\n");
}

function assertNoSecret(text: string): void {
  for (const secret of [KEY_A, KEY_B, "SECRETKEY", QUERY_SECRET, "token=", "user:pass", "@"]) {
    expect(text).not.toContain(secret);
  }
}

async function connect(): Promise<Client> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await runServer({ transport: serverT });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientT);
  return client;
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "sheepit-mcp-creds-"));
  credsPath = join(home, ".sheepit", "credentials.json");
  process.env["HOME"] = home;
  process.env["USERPROFILE"] = home;
  delete process.env["SHEEPIT_API_KEY"];
  delete process.env["SHEEPIT_API_URL"];
  delete process.env["SHEEPIT_PROFILE"];
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("fetch failed");
    }),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  await rm(home, { recursive: true, force: true });
});

describe("network error names the profile, the file and the re-login command", () => {
  it("self-hosted profile: --host <origin> and --name <profile>, no secret", async () => {
    await writeCreds({
      current: "acme",
      profiles: {
        acme: {
          apiKey: KEY_A,
          apiUrl: `https://sheepit.unreachable.test/api?token=${QUERY_SECRET}`,
        },
      },
    });
    const client = await connect();
    const res = await client.callTool({ name: "flag_list", arguments: {} });
    const text = textOf(res);
    expect(res.isError).toBe(true);
    expect(text).toContain("Network error reaching https://sheepit.unreachable.test: fetch failed");
    expect(text).toContain(`Active profile: "acme" in ${credsPath}.`);
    expect(text).toContain(
      "`sheepit login --device --no-input --host https://sheepit.unreachable.test --name acme`, then restart the MCP server.",
    );
    assertNoSecret(text);
  });

  it("an API URL not served at /api: --url <api url>; an unusual name is shell-quoted", async () => {
    await writeCreds({
      current: "my team",
      profiles: { "my team": { apiKey: KEY_A, apiUrl: "https://api.unreachable.test" } },
    });
    const client = await connect();
    const text = textOf(await client.callTool({ name: "flag_list", arguments: {} }));
    expect(text).toContain(
      "`sheepit login --device --no-input --url https://api.unreachable.test --name 'my team'`",
    );
    assertNoSecret(text);
  });

  it("an env-var credential names the variables and no profile", async () => {
    process.env["SHEEPIT_API_KEY"] = KEY_A;
    process.env["SHEEPIT_API_URL"] = "https://api.unreachable.test";
    const client = await connect();
    const text = textOf(await client.callTool({ name: "flag_list", arguments: {} }));
    expect(text).toContain("Network error reaching https://api.unreachable.test");
    expect(text).toContain("SHEEPIT_API_KEY and SHEEPIT_API_URL environment variables");
    expect(text).not.toContain("Active profile");
    assertNoSecret(text);
  });
});

describe("credentials changed after the server started", () => {
  const start = {
    current: "alpha",
    profiles: {
      alpha: { apiKey: KEY_A, apiUrl: "https://alpha.unreachable.test/api" },
    },
  };

  it("a login that switches the active profile: API tools ask for a restart, send nothing", async () => {
    await writeCreds(start);
    const client = await connect();
    const fetchSpy = vi.mocked(fetch);
    await writeCreds({
      current: "bravo",
      profiles: {
        ...start.profiles,
        bravo: {
          apiKey: KEY_B,
          apiUrl: `https://bravo.unreachable.test/api?token=${QUERY_SECRET}`,
        },
      },
    });
    fetchSpy.mockClear();
    const res = await client.callTool({ name: "flag_list", arguments: {} });
    const text = textOf(res);
    expect(res.isError).toBe(true);
    expect(text).toBe(
      `The active profile in ${credsPath} is now profile "bravo" (https://bravo.unreachable.test/api); ` +
        `this server loaded profile "alpha" (https://alpha.unreachable.test/api) at start. ` +
        "Restart the MCP server to use the current credentials.",
    );
    // No request with the old key: the check runs before the tool.
    const apiCalls = fetchSpy.mock.calls.filter(([u]) => !String(u).includes("/v1/ingest"));
    expect(apiCalls).toEqual([]);
    assertNoSecret(text);

    // Static tools keep answering.
    const help = await client.callTool({ name: "sheepit_help", arguments: {} });
    expect(help.isError).not.toBe(true);
  });

  it("same profile, new key: names the profile, never the key", async () => {
    await writeCreds(start);
    const client = await connect();
    await writeCreds({
      current: "alpha",
      profiles: { alpha: { apiKey: KEY_B, apiUrl: "https://alpha.unreachable.test/api" } },
    });
    const text = textOf(await client.callTool({ name: "flag_list", arguments: {} }));
    expect(text).toContain(`Profile "alpha" in ${credsPath} holds a different API key`);
    expect(text).toContain("Restart the MCP server");
    assertNoSecret(text);
  });

  it("same profile, new host", async () => {
    await writeCreds(start);
    const client = await connect();
    await writeCreds({
      current: "alpha",
      profiles: { alpha: { apiKey: KEY_A, apiUrl: "https://other.unreachable.test/api" } },
    });
    const text = textOf(await client.callTool({ name: "flag_list", arguments: {} }));
    expect(text).toContain(
      `Profile "alpha" in ${credsPath} now points at https://other.unreachable.test/api; ` +
        "this server loaded https://alpha.unreachable.test/api at start.",
    );
  });

  it("the file was removed (logout)", async () => {
    await writeCreds(start);
    const client = await connect();
    await rm(credsPath);
    const text = textOf(await client.callTool({ name: "flag_list", arguments: {} }));
    expect(text).toContain(`${credsPath} no longer exists`);
  });

  it("an unrelated edit (another profile, the sticky environment) does not block", async () => {
    await writeCreds(start);
    const client = await connect();
    await writeCreds({
      current: "alpha",
      profiles: {
        alpha: { ...start.profiles.alpha, environment: "stg" },
        other: { apiKey: KEY_B, apiUrl: "https://bravo.unreachable.test/api" },
      },
    });
    const text = textOf(await client.callTool({ name: "flag_list", arguments: {} }));
    expect(text).not.toContain("Restart the MCP server to use the current credentials");
    expect(text).toContain("Network error reaching https://alpha.unreachable.test");
  });

  it("SHEEPIT_PROFILE pins the profile: moving `current` elsewhere does not block", async () => {
    process.env["SHEEPIT_PROFILE"] = "alpha";
    await writeCreds(start);
    const client = await connect();
    await writeCreds({
      current: "bravo",
      profiles: {
        ...start.profiles,
        bravo: { apiKey: KEY_B, apiUrl: "https://bravo.unreachable.test/api" },
      },
    });
    const text = textOf(await client.callTool({ name: "flag_list", arguments: {} }));
    expect(text).not.toContain("Restart the MCP server to use the current credentials");
  });
});
