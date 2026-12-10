/**
 * Plan the edit that puts our `[mcp_servers.sheepit]` table into Codex's
 * `~/.codex/config.toml` (format: https://learn.chatgpt.com/docs/extend/mcp?surface=cli).
 *
 * Two layers, so a mistake in either is a refusal, never corruption:
 *   1. `toml-statements.ts` finds statement byte offsets so we can SPLICE —
 *      the user's comments, formatting, line endings and BOM survive.
 *   2. `smol-toml` parses the original (refuse if it does not parse) and the
 *      result, and the write is refused unless the result deep-equals the
 *      original with exactly our `command`/`args` set — so every other value,
 *      including the user's own keys in our table (e.g. an
 *      `[mcp_servers.sheepit.env]`), is provably unchanged.
 * We own only `command` and `args`; nothing else in the table is ever touched.
 */

import { isDeepStrictEqual } from "node:util";
import { parse } from "smol-toml";
import { scanStatements, type TomlStatement } from "./toml-statements.js";

export const CODEX_TABLE = "mcp_servers.sheepit";
const OWNED_KEYS = ["command", "args"] as const;

export interface CodexServerEntry {
  command: string;
  args: readonly string[];
}

export type CodexTomlPlan =
  | { kind: "already_present" }
  | { kind: "conflict"; detail: string }
  | { kind: "write"; next: string };

type Table = Record<string, unknown>;
class EditRefused extends Error {}

const isTable = (v: unknown): v is Table =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Our values are plain ASCII, where a JSON string literal is a valid TOML basic string. */
const tomlString = (s: string): string => JSON.stringify(s);

function renderOwnedKeys(entry: CodexServerEntry, eol: string): string {
  return (
    `command = ${tomlString(entry.command)}${eol}` +
    `args = [${entry.args.map(tomlString).join(", ")}]${eol}`
  );
}

export function renderCodexBlock(entry: CodexServerEntry, eol = "\n"): string {
  return `[${CODEX_TABLE}]${eol}${renderOwnedKeys(entry, eol)}`;
}

function tryParse(text: string): Table | null {
  try {
    return parse(text);
  } catch {
    return null;
  }
}

/** The parser's own reason, e.g. "integer value cannot be represented losslessly (line 1, column 7)". */
function parseFailure(text: string): string | null {
  try {
    parse(text);
    return null;
  } catch (err) {
    const e = err as { message?: unknown; line?: unknown; column?: unknown };
    const first = typeof e.message === "string" ? e.message.split("\n")[0]! : "parse error";
    const reason = first.replace(/^Invalid TOML document:\s*/, "");
    const where =
      typeof e.line === "number" && typeof e.column === "number"
        ? ` (line ${e.line}, column ${e.column})`
        : "";
    return `${reason}${where}`;
  }
}

/**
 * Keys that make a Codex server entry an HTTP (streamable_http) server; Codex
 * rejects any of them next to `command` (codex-rs/config/src/mcp_types.rs,
 * the `throw_if_set("stdio", …)` checks).
 */
const HTTP_TRANSPORT_KEYS = [
  "url",
  "bearer_token_env_var",
  "bearer_token",
  "http_headers",
  "env_http_headers",
  "http_headers_helper",
  "oauth",
  "oauth_resource",
  "auth",
] as const;

/** `doc.mcp_servers.sheepit`, or undefined. */
function sheepitOf(doc: Table): unknown {
  const servers = doc["mcp_servers"];
  return isTable(servers) ? servers["sheepit"] : undefined;
}

/** `before` with exactly our owned keys set — what a correct edit must parse to. */
function expectedAfter(before: Table, entry: CodexServerEntry): Table {
  const servers = isTable(before["mcp_servers"]) ? before["mcp_servers"] : {};
  const current = isTable(servers["sheepit"]) ? servers["sheepit"] : {};
  return {
    ...before,
    mcp_servers: {
      ...servers,
      sheepit: { ...current, command: entry.command, args: [...entry.args] },
    },
  };
}

/**
 * Order-, prototype- and date-class-insensitive fingerprint of a parsed
 * document (the parser builds null-prototype tables and its own date type).
 */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) =>
    isTable(val)
      ? Object.fromEntries(
          Object.keys(val)
            .sort()
            .map((k) => [k, val[k]]),
        )
      : val,
  );
}

const ownsMatch = (table: Table, entry: CodexServerEntry): boolean =>
  table["command"] === entry.command && isDeepStrictEqual(table["args"], [...entry.args]);

const isOurHeader = (s: TomlStatement): boolean =>
  s.kind === "header" && s.key.length === 2 && s.key[0] === "mcp_servers" && s.key[1] === "sheepit";

function firstEol(text: string): string {
  const nl = text.indexOf("\n");
  return nl > 0 && text[nl - 1] === "\r" ? "\r\n" : "\n";
}

/** Why an existing `sheepit` entry cannot be spliced into, or null when it can. */
function headerProblem(text: string): string | null {
  let stmts: TomlStatement[];
  try {
    stmts = scanStatements(text);
  } catch {
    return `could not locate [${CODEX_TABLE}] safely; edit it by hand`;
  }
  if (stmts.some(isOurHeader)) return null;
  const subTable = stmts.some(
    (s) =>
      s.kind === "header" &&
      s.key.length > 2 &&
      s.key[0] === "mcp_servers" &&
      s.key[1] === "sheepit",
  );
  return subTable
    ? `"sheepit" has sub-tables but no table of its own; add a [${CODEX_TABLE}] header above them, then re-run`
    : `"sheepit" is declared with dotted keys or inline; move it under its own [${CODEX_TABLE}] header, then re-run`;
}

/** Rewrite our owned keys inside the existing `[mcp_servers.sheepit]` table body. */
function spliceOwned(text: string, entry: CodexServerEntry, eol: string): string {
  const stmts = scanStatements(text);
  const headers = stmts.filter(isOurHeader);
  if (headers.length !== 1) {
    throw new EditRefused(
      `"sheepit" is declared without its own [${CODEX_TABLE}] header; edit it by hand`,
    );
  }
  const header = headers[0]!;
  const idx = stmts.indexOf(header);
  const body: TomlStatement[] = [];
  for (const s of stmts.slice(idx + 1)) {
    if (s.kind === "header") break;
    body.push(s);
  }
  const owned = body.filter(
    (s) =>
      s.kind === "kv" &&
      s.key.length === 1 &&
      (OWNED_KEYS as readonly string[]).includes(s.key[0]!),
  );
  const lead = text[header.end - 1] === "\n" ? "" : eol;
  // Applied right to left; at a shared offset, delete the old key before inserting.
  const edits = [
    { start: header.end, end: header.end, insert: lead + renderOwnedKeys(entry, eol) },
    ...owned.map((s) => ({ start: s.start, end: s.end, insert: "" })),
  ].sort((a, b) => b.start - a.start || b.end - a.end);
  let next = text;
  for (const e of edits) next = next.slice(0, e.start) + e.insert + next.slice(e.end);
  return next;
}

export function planCodexToml(
  raw: string | null,
  entry: CodexServerEntry,
  opts: { force: boolean },
): CodexTomlPlan {
  const text = raw ?? "";
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const before = tryParse(text.slice(bom.length));
  if (before === null) {
    const why = parseFailure(text.slice(bom.length)) ?? "parse error";
    return {
      kind: "conflict",
      detail: `the TOML parser rejected the file: ${why}; fix it, then re-run`,
    };
  }

  const existing = sheepitOf(before);
  if (existing !== undefined && !isTable(existing)) {
    return {
      kind: "conflict",
      detail: `mcp_servers.sheepit is not a single table (e.g. [[${CODEX_TABLE}]]); edit it by hand`,
    };
  }
  if (existing !== undefined) {
    const http = HTTP_TRANSPORT_KEYS.filter((k) => k in existing);
    if (http.length > 0) {
      return {
        kind: "conflict",
        detail:
          `[${CODEX_TABLE}] is an HTTP server entry (${http.join(", ")}); Codex rejects ` +
          "command/args alongside it. Remove that table or rename it, then re-run",
      };
    }
    // Checked before the header question: Codex's own writer may declare a
    // matching entry inline or with dotted keys, and that is already done.
    if (ownsMatch(existing, entry)) return { kind: "already_present" };
    // `sheepit` exists but has no header of its own (only a sub-table such as
    // [mcp_servers.sheepit.env], a dotted key, or an inline table): we cannot
    // splice into it, and --force would not change that.
    const noHeader = headerProblem(text);
    if (noHeader !== null) return { kind: "conflict", detail: noHeader };
  }
  if (existing !== undefined && !opts.force) {
    return {
      kind: "conflict",
      detail: "existing entry differs from ours; pass --force to overwrite",
    };
  }

  const eol = firstEol(text);
  let next: string;
  if (existing === undefined) {
    const body = text.slice(bom.length);
    const sep = body === "" ? "" : body.endsWith("\n") ? eol : eol + eol;
    next = text + sep + renderCodexBlock(entry, eol);
  } else {
    try {
      next = spliceOwned(text, entry, eol);
    } catch (err) {
      const detail =
        err instanceof EditRefused
          ? err.message
          : `could not locate [${CODEX_TABLE}] safely; edit it by hand`;
      return { kind: "conflict", detail };
    }
  }

  // Structural guard: every scanner mistake becomes a refusal here.
  const after = tryParse(next.slice(bom.length));
  if (after === null || canonical(after) !== canonical(expectedAfter(before, entry))) {
    return {
      kind: "conflict",
      detail: `adding [${CODEX_TABLE}] here would change other settings (e.g. an inline mcp_servers = { … } table); edit it by hand`,
    };
  }
  return { kind: "write", next };
}
