import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AGENT_ENVS,
  detectAgentEnv,
  normalizeAgentHost,
  sanitizeClientVersion,
} from "./agent-env.js";

interface Fixture {
  name: string;
  env: Record<string, string>;
  tty: boolean;
  expect: [string, string];
}
const fixtures = JSON.parse(
  readFileSync(new URL("./agent-env.fixtures.json", import.meta.url), "utf8"),
) as Fixture[];

describe("detectAgentEnv (shared fixture)", () => {
  it.each(fixtures)("$name", ({ env, tty, expect: [agentEnv, confidence] }) => {
    expect(detectAgentEnv(env, tty)).toEqual({ agent_env: agentEnv, agent_confidence: confidence });
  });

  it("only ever returns a value from the enum", () => {
    for (const f of fixtures) expect(AGENT_ENVS).toContain(detectAgentEnv(f.env, f.tty).agent_env);
  });
});

describe("normalizeAgentHost", () => {
  it.each([
    ["claude-code", "claude_code"],
    ["claude-ai", "claude_desktop"],
    ["cursor-vscode", "cursor"],
    ["codex-mcp-client", "codex"],
    ["Visual Studio Code", "vscode"],
    ["Zed", "zed"],
    ["totally-unknown", "other"],
    ["<script>alert(1)</script>", "other"],
  ])("%s -> %s", (raw, expected) => {
    expect(normalizeAgentHost(raw)).toBe(expected);
  });

  it("is undefined when the client sent no name", () => {
    expect(normalizeAgentHost(undefined)).toBeUndefined();
    expect(normalizeAgentHost("")).toBeUndefined();
  });
});

describe("sanitizeClientVersion", () => {
  it("keeps version-shaped strings and drops everything else", () => {
    expect(sanitizeClientVersion("1.2.3-beta.1")).toBe("1.2.3-beta.1");
    expect(sanitizeClientVersion("/Users/me/secret")).toBeUndefined();
    expect(sanitizeClientVersion("x".repeat(40))).toBeUndefined();
    expect(sanitizeClientVersion(undefined)).toBeUndefined();
  });
});
