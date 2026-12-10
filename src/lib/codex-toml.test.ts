import { describe, it, expect } from "vitest";
import { parse } from "smol-toml";
import { planCodexToml, renderCodexBlock } from "./codex-toml.js";

const ENTRY = { command: "npx", args: ["-y", "@sheepit-ai/mcp", "serve"] } as const;
const BLOCK = renderCodexBlock(ENTRY);
const OURS = { command: "npx", args: ["-y", "@sheepit-ai/mcp", "serve"] };

function written(raw: string | null, force = false): string {
  const plan = planCodexToml(raw, ENTRY, { force });
  if (plan.kind !== "write") throw new Error(`expected write, got ${JSON.stringify(plan)}`);
  return plan.next;
}

type Doc = { mcp_servers?: Record<string, unknown> };
const doc = (s: string): Doc => parse(s.replace(/^\uFEFF/, "")) as Doc;

describe("planCodexToml — basics", () => {
  it("writes just our table into an empty / missing file", () => {
    expect(written(null)).toBe(BLOCK);
    expect(written("")).toBe(BLOCK);
  });

  it("adds the missing final newline before appending", () => {
    expect(written('model = "o3"')).toBe(`model = "o3"\n\n${BLOCK}`);
  });

  it("compares the keys we own structurally (quoting, spacing, order, comments)", () => {
    const raw = [
      "[ mcp_servers.'sheepit' ] # ours",
      "# comment",
      'args=["-y","@sheepit-ai/mcp","serve"]',
      'command = "npx"   # trailing',
      "",
    ].join("\n");
    expect(planCodexToml(raw, ENTRY, { force: false }).kind).toBe("already_present");
  });

  it("does not mistake another server whose name starts with sheepit for ours", () => {
    const raw = '[mcp_servers.sheepit-dev]\ncommand = "node"\n';
    expect(written(raw)).toBe(`${raw}\n${BLOCK}`);
  });

  it("ignores a header-looking line inside a multi-line string", () => {
    const raw = 'instructions = """\n[mcp_servers.sheepit]\n"""\n';
    expect(written(raw)).toBe(`${raw}\n${BLOCK}`);
  });

  it("refuses a file that is not valid TOML rather than editing it", () => {
    const plan = planCodexToml("this is = = not toml\n", ENTRY, { force: true });
    expect(plan.kind).toBe("conflict");
  });
});

describe("planCodexToml — review repros (scanner desync must never corrupt)", () => {
  const SIBLING = '[mcp_servers.github]\ncommand = "gh"\nenv = { GITHUB_TOKEN = "secret" }\n';

  it('a `"""` inside a comment does not hide our existing table', () => {
    const raw = `# use """ for multi-line\n${BLOCK}\n${SIBLING}`;
    expect(planCodexToml(raw, ENTRY, { force: false }).kind).toBe("already_present");
  });

  it('a `"""` inside a comment + --force keeps sibling servers and their secrets', () => {
    const raw = `# use """ for multi-line\n[mcp_servers.sheepit]\ncommand = "node"\n\n${SIBLING}`;
    const next = written(raw, true);
    expect(doc(next).mcp_servers).toEqual({
      sheepit: OURS,
      github: { command: "gh", env: { GITHUB_TOKEN: "secret" } },
    });
  });

  it('a `"""` inside a single-quoted string does not desync the scanner', () => {
    const raw = `note = 'uses """ quoting'\n[mcp_servers.sheepit]\ncommand = "node"\n\n${SIBLING}`;
    expect(planCodexToml(raw, ENTRY, { force: false }).kind).toBe("conflict");
    const next = written(raw, true);
    expect(doc(next)).toEqual({
      note: 'uses """ quoting',
      mcp_servers: { sheepit: OURS, github: { command: "gh", env: { GITHUB_TOKEN: "secret" } } },
    });
  });

  it("refuses to append after an inline `mcp_servers = { … }` table (would be invalid TOML)", () => {
    const raw = 'mcp_servers = { github = { command = "gh" } }\n';
    expect(planCodexToml(raw, ENTRY, { force: true }).kind).toBe("conflict");
  });

  it("refuses a single-quoted dotted-key declaration of our server", () => {
    const raw = "'mcp_servers'.sheepit.command = \"x\"\n";
    expect(planCodexToml(raw, ENTRY, { force: true }).kind).toBe("conflict");
  });

  it("keeps a table whose quoted key contains `]` under --force", () => {
    const raw = `[mcp_servers.sheepit]\ncommand = "node"\n[x."]"]\na = 1\n`;
    expect(doc(written(raw, true))).toEqual({
      mcp_servers: { sheepit: OURS },
      x: { "]": { a: 1 } },
    });
  });

  it("a nested array line inside our args is not a table header", () => {
    const raw = `[mcp_servers.sheepit]\nargs = [\n["a"],\n]\ncommand = "node"\n[profiles.p]\nm = 1\n`;
    expect(doc(written(raw, true))).toEqual({
      mcp_servers: { sheepit: OURS },
      profiles: { p: { m: 1 } },
    });
  });

  it("refuses an array-of-tables [[mcp_servers.sheepit]]", () => {
    const raw = '[[mcp_servers.sheepit]]\ncommand = "node"\n';
    expect(planCodexToml(raw, ENTRY, { force: true }).kind).toBe("conflict");
  });

  it("refuses a duplicated table (invalid TOML) even with --force", () => {
    expect(planCodexToml(`${BLOCK}\n${BLOCK}`, ENTRY, { force: true }).kind).toBe("conflict");
  });
});

describe("planCodexToml — preserving the user's own keys and bytes", () => {
  it("an env sub-table does not make our entry 'differ'", () => {
    const raw = `${BLOCK}\n[mcp_servers.sheepit.env]\nDO_NOT_TRACK = "1"\n`;
    expect(planCodexToml(raw, ENTRY, { force: false }).kind).toBe("already_present");
  });

  it("--force rewrites only command/args, keeping env, extra keys and a split sub-table", () => {
    const raw = [
      "[mcp_servers.sheepit]",
      'command = "node"',
      "startup_timeout_sec = 30",
      'args = ["./local.js"]',
      "",
      "[profiles.x]",
      "a = 1",
      "",
      "[mcp_servers.sheepit.env]",
      'SHEEPIT_API_KEY = "k"',
      "",
    ].join("\n");
    const next = written(raw, true);
    expect(doc(next)).toEqual({
      mcp_servers: { sheepit: { ...OURS, startup_timeout_sec: 30, env: { SHEEPIT_API_KEY: "k" } } },
      profiles: { x: { a: 1 } },
    });
    expect(next).toContain(
      '[profiles.x]\na = 1\n\n[mcp_servers.sheepit.env]\nSHEEPIT_API_KEY = "k"\n',
    );
  });

  it("keeps CRLF line endings, and only the lines we add use them", () => {
    const raw = 'model = "o3"\r\n';
    expect(written(raw)).toBe(`model = "o3"\r\n\r\n${BLOCK.replace(/\n/g, "\r\n")}`);
  });

  it("does not rewrite line endings it did not add (mixed file)", () => {
    const raw = "a = 1\r\nb = 2\n";
    expect(written(raw)).toBe(`a = 1\r\nb = 2\n\r\n${BLOCK.replace(/\n/g, "\r\n")}`);
  });

  it("keeps a BOM, including when our table is the first line", () => {
    expect(written('\uFEFFmodel = "o3"\n')).toBe(`\uFEFFmodel = "o3"\n\n${BLOCK}`);
    const raw = '\uFEFF[mcp_servers.sheepit]\ncommand = "node"\n';
    const next = written(raw, true);
    expect(next.startsWith("\uFEFF[mcp_servers.sheepit]\n")).toBe(true);
    expect(doc(next).mcp_servers).toEqual({ sheepit: OURS });
  });
});

describe("planCodexToml — transport + messages (follow-up to #1103)", () => {
  // Codex's stdio transport rejects every one of these next to `command`
  // (codex-rs/config/src/mcp_types.rs, `throw_if_set("stdio", …)`).
  const HTTP_KEYS: [string, string][] = [
    ["url", '"https://example.test/mcp"'],
    ["bearer_token_env_var", '"TOKEN"'],
    ["bearer_token", '"t"'],
    ["http_headers", '{ A = "b" }'],
    ["env_http_headers", '{ A = "B" }'],
    ["http_headers_helper", '"helper"'],
    ["oauth", '{ client_id = "c" }'],
    ["oauth_resource", '"r"'],
    ["auth", '"x"'],
  ];

  it.each(HTTP_KEYS)("refuses, even with --force, to add command/args beside %s", (key, value) => {
    const raw = `[mcp_servers.sheepit]\n${key} = ${value}\n`;
    const plan = planCodexToml(raw, ENTRY, { force: true });
    expect(plan.kind).toBe("conflict");
    if (plan.kind === "conflict") {
      expect(plan.detail).toContain(key);
      expect(plan.detail).toMatch(/remove .*or rename/i);
    }
  });

  it("reports an HTTP table that already carries our command/args as a conflict too", () => {
    const raw = `${BLOCK}url = "https://example.test/mcp"\n`;
    expect(planCodexToml(raw, ENTRY, { force: false }).kind).toBe("conflict");
  });

  it("names the parser's reason for a value it cannot represent, not 'not valid TOML'", () => {
    const plan = planCodexToml("big = 99999999999999999999\n", ENTRY, { force: false });
    expect(plan.kind).toBe("conflict");
    if (plan.kind === "conflict") {
      expect(plan.detail).not.toContain("not valid TOML");
      expect(plan.detail).toContain("cannot be represented losslessly");
      expect(plan.detail).toContain("line 1");
    }
  });

  it("a matching entry Codex's own writer declares inline or with dotted keys is already present", () => {
    const inline =
      '[mcp_servers]\nsheepit = { command = "npx", args = ["-y", "@sheepit-ai/mcp", "serve"] }\n';
    const dotted =
      'mcp_servers.sheepit.command = "npx"\nmcp_servers.sheepit.args = ["-y", "@sheepit-ai/mcp", "serve"]\n';
    for (const raw of [inline, dotted]) {
      expect(planCodexToml(raw, ENTRY, { force: false }).kind).toBe("already_present");
      expect(planCodexToml(raw, ENTRY, { force: true }).kind).toBe("already_present");
    }
  });

  it("an env-sub-table-only declaration asks for the missing header (with or without --force)", () => {
    const raw = '[mcp_servers.sheepit.env]\nDO_NOT_TRACK = "1"\n';
    for (const force of [false, true]) {
      const plan = planCodexToml(raw, ENTRY, { force });
      expect(plan.kind).toBe("conflict");
      if (plan.kind === "conflict") {
        expect(plan.detail).toContain("add a [mcp_servers.sheepit] header");
        expect(plan.detail).not.toContain("--force");
      }
    }
  });
});

describe("smol-toml pin", () => {
  it("is an exact version: the safety guard's semantics must not float with npx installs", async () => {
    const { readFileSync } = await import("node:fs");
    const pkg: unknown = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    );
    const deps = (pkg as { dependencies?: Record<string, string> }).dependencies ?? {};
    expect(deps["smol-toml"]).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
