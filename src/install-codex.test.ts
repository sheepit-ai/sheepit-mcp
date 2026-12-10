/**
 * `sheepit-mcp install` for Codex + client detection. Codex reads MCP
 * servers from `~/.codex/config.toml` `[mcp_servers.<name>]` tables
 * (https://learn.chatgpt.com/docs/extend/mcp?surface=cli); until this suite
 * existed the installer wrote `~/.codex/config.json` `tools.mcp`, a file
 * Codex never reads, so `install --yes` reported success and did nothing.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let tmpHome: string;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), "sheepit-mcp-install-codex-"));
  process.env["HOME"] = tmpHome;
  process.env["APPDATA"] = tmpHome;
});

afterEach(() => {
  rmSync(tmpHome, { recursive: true, force: true });
});

async function run(args: string[]): Promise<string> {
  const mod = await import("./install.js");
  const origWrite = process.stdout.write.bind(process.stdout);
  let out = "";
  process.stdout.write = ((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    mod.runInstall(args);
  } finally {
    process.stdout.write = origWrite;
  }
  return out;
}

const codexDir = (): string => join(tmpHome, ".codex");
const codexToml = (): string => join(codexDir(), "config.toml");

const OUR_BLOCK =
  '[mcp_servers.sheepit]\ncommand = "npx"\nargs = ["-y", "@sheepit-ai/mcp", "serve"]\n';

const USER_CONFIG = [
  "# my codex settings",
  'model = "o3"',
  "",
  "[mcp_servers.context7]",
  'command = "npx"',
  'args = ["-y", "@upstash/context7-mcp"]',
  "",
  "[profiles.fast]",
  'model = "o4-mini" # inline comment',
  "",
].join("\n");

describe("sheepit-mcp install — Codex", () => {
  it("writes a [mcp_servers.sheepit] table into ~/.codex/config.toml, never config.json", async () => {
    await run(["--yes", "--client=codex"]);
    expect(readFileSync(codexToml(), "utf8")).toBe(OUR_BLOCK);
    expect(existsSync(join(codexDir(), "config.json"))).toBe(false);
  });

  it("preserves every byte of the existing TOML and appends only our table", async () => {
    mkdirSync(codexDir(), { recursive: true });
    writeFileSync(codexToml(), USER_CONFIG);
    await run(["--yes", "--client=codex"]);
    expect(readFileSync(codexToml(), "utf8")).toBe(`${USER_CONFIG}\n${OUR_BLOCK}`);
  });

  it("is idempotent — a second run changes nothing and writes no backup", async () => {
    mkdirSync(codexDir(), { recursive: true });
    writeFileSync(codexToml(), USER_CONFIG);
    await run(["--yes", "--client=codex"]);
    const afterFirst = readFileSync(codexToml(), "utf8");
    expect(afterFirst).toBe(`${USER_CONFIG}\n${OUR_BLOCK}`);
    const backupsAfterFirst = readdirSync(codexDir()).filter((n) => n.includes(".bak."));

    const out = await run(["--yes", "--client=codex"]);
    expect(readFileSync(codexToml(), "utf8")).toBe(afterFirst);
    expect(readdirSync(codexDir()).filter((n) => n.includes(".bak."))).toEqual(backupsAfterFirst);
    expect(out).toContain("already present");
  });

  it("leaves a differing sheepit table alone without --force", async () => {
    mkdirSync(codexDir(), { recursive: true });
    const custom = `${USER_CONFIG}\n[mcp_servers.sheepit]\ncommand = "node"\nargs = ["./local.js"]\n`;
    writeFileSync(codexToml(), custom);
    await run(["--yes", "--client=codex"]);
    expect(readFileSync(codexToml(), "utf8")).toBe(custom);
  });

  it("--force rewrites only command/args, keeping the user's env sub-table", async () => {
    mkdirSync(codexDir(), { recursive: true });
    const before = [
      'model = "o3"',
      "",
      "[mcp_servers.sheepit]",
      'command = "node"',
      'args = ["./local.js"]',
      "",
      "[mcp_servers.sheepit.env]",
      'DO_NOT_TRACK = "1"',
      "",
      "# belongs to the next table",
      "[profiles.fast]",
      'model = "o4-mini"',
      "",
    ].join("\n");
    writeFileSync(codexToml(), before);
    await run(["--yes", "--force", "--client=codex"]);
    const after = readFileSync(codexToml(), "utf8");
    expect(after).toBe(
      [
        'model = "o3"',
        "",
        OUR_BLOCK,
        "[mcp_servers.sheepit.env]",
        'DO_NOT_TRACK = "1"',
        "",
        "# belongs to the next table",
        "[profiles.fast]",
        'model = "o4-mini"',
        "",
      ].join("\n"),
    );
    const backups = readdirSync(codexDir()).filter((n) => n.includes(".bak."));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(codexDir(), backups[0]!), "utf8")).toBe(before);

    // And a plain re-run now treats the entry as ours despite the env table.
    const out = await run(["--yes", "--client=codex"]);
    expect(out).toContain("already present");
  });

  it("refuses to edit a sheepit entry declared in a form it cannot rewrite safely", async () => {
    mkdirSync(codexDir(), { recursive: true });
    const inline = '[mcp_servers]\nsheepit = { command = "node", args = ["x.js"] }\n';
    writeFileSync(codexToml(), inline);
    await run(["--yes", "--force", "--client=codex"]);
    expect(readFileSync(codexToml(), "utf8")).toBe(inline);
  });
});

describe("sheepit-mcp install — client detection", () => {
  it("without --client, configures no client whose config dir is absent", async () => {
    const out = await run(["--yes"]);
    expect(readdirSync(tmpHome)).toEqual([]);
    expect(out).toContain("not detected");
    // Nothing happened, so no "Done" — say so, in the words the web
    // onboarding troubleshooting text (connect-claude/page.tsx) quotes.
    expect(out).not.toContain("Done.");
    expect(out).toContain("no clients detected");
    expect(out).toContain("--client=");
  });

  it("without --client, configures only the clients that are present", async () => {
    mkdirSync(codexDir(), { recursive: true });
    await run(["--yes"]);
    expect(readFileSync(codexToml(), "utf8")).toBe(OUR_BLOCK);
    expect(existsSync(join(tmpHome, ".cursor"))).toBe(false);
    expect(existsSync(join(tmpHome, ".claude.json"))).toBe(false);
  });

  it("an explicit --client installs even when that client is not detected", async () => {
    await run(["--yes", "--client=cursor"]);
    expect(existsSync(join(tmpHome, ".cursor", "mcp.json"))).toBe(true);
  });
});
