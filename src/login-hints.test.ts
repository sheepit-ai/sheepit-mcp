/**
 * Setup and re-auth text this server prints names `sheepit login --device --no-input`. The MCP
 * server and the CLI version independently, so a hint printed here can meet a CLI older than the
 * one that only opens a browser in an interactive terminal; the flags keep that run from raising a
 * page on the machine an agent is driving.
 *
 * Scans every non-test source file under src/, so a new hint is covered the day it is written.
 * A mention is a hint unless it names the login as a thing, not a command to run: a bare
 * `` `sheepit login` `` that is followed by "key" / "profile" or follows a preposition ("a key
 * from `sheepit login`"). A mention with any flag is always a command.
 */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { recoveryHint } from "./lib/api-client.js";

const SRC = fileURLToPath(new URL(".", import.meta.url));

/** Hints that are deliberately bare, with the reason. Keyed `file: line text (trimmed)`. */
const ALLOWED = new Map([
  [
    'lib/unconfigured.ts: export const LOGIN_COMMAND = "npx @sheepit-ai/cli login --source mcp";',
    "the pinned `login_command` field of sheepit_connect; never the recommended command",
  ],
]);

const MENTION = /(?:sheepit|@sheepit-ai\/cli) login\b/g;
// `["\s+,]*` lets the noun sit in the next piece of a concatenated string ("a `sheepit login`", "key").
const NOUN_AFTER = /^`["\s+,]*(?:key|profile)\b/;
const PREPOSITION_BEFORE = /\b(?:by|from|with|of|aim|de|crea|apunta)\s+`$/;

async function sources(): Promise<string[]> {
  const all = await readdir(SRC, { recursive: true });
  return all.filter(
    (f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.includes("generated"),
  );
}

/** `file:line` of every bare login hint in non-comment source. */
async function bareHints(): Promise<string[]> {
  const out: string[] = [];
  for (const f of await sources()) {
    // Comment lines are for maintainers; blank them so line numbers and offsets stay put.
    const text = (await readFile(join(SRC, f), "utf8"))
      .split("\n")
      .map((l) => (/^\s*(\*|\/\/|\/\*)/.test(l) ? "" : l))
      .join("\n");
    for (const m of text.matchAll(MENTION)) {
      const at = m.index!;
      const after = text.slice(at + m[0].length).replace(/\\`/g, "`");
      const before = text.slice(0, at).replace(/\\`/g, "`");
      const command = after.split(/[`"'\n#]/)[0]!;
      if (/--device\b/.test(command) && /--no-input\b/.test(command)) continue;
      if (command.trim() === "" && (NOUN_AFTER.test(after) || PREPOSITION_BEFORE.test(before)))
        continue;
      const lineNo = text.slice(0, at).split("\n").length;
      const line = `${f}: ${text.split("\n")[lineNo - 1]!.trim()}`;
      if (!ALLOWED.has(line)) out.push(`${f}:${lineNo}`);
    }
  }
  return out;
}

describe("MCP login hints", () => {
  it("every `sheepit login` a person or agent is told to run, anywhere in src/, carries --device --no-input", async () => {
    expect(await bareHints()).toEqual([]);
  });

  it("the scan reaches the files that print hints", async () => {
    const files = await sources();
    for (const f of ["index.ts", "install.ts", "lib/api-client.ts", "lib/credentials.ts"])
      expect(files).toContain(f);
    expect(files.some((f) => f.startsWith("tools/help-content-"))).toBe(true);
  });

  it("every allowlisted line still exists, so the list cannot go stale", async () => {
    const lines = new Set<string>();
    for (const f of await sources())
      for (const l of (await readFile(join(SRC, f), "utf8")).split("\n"))
        lines.add(`${f}: ${l.trim()}`);
    for (const k of ALLOWED.keys()) expect(lines).toContain(k);
  });

  it("the 401 hint", () => {
    expect(recoveryHint(401, "UNAUTHORIZED")).toContain("sheepit login --device --no-input");
  });
});
