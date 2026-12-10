/**
 * Split a TOML document into top-level statements with byte offsets, so
 * `codex-toml.ts` can splice our table without re-serialising the user's
 * file. It understands exactly what decides where a statement starts and
 * ends — comments, the four string forms, and multi-line arrays / inline
 * tables — and nothing about values. It is NOT the safety net:
 * `codex-toml.ts` re-parses every result with a real TOML parser and
 * refuses any edit that changed something it did not mean to.
 */

export type TomlStatement =
  | { kind: "header"; key: string[]; isArray: boolean; start: number; end: number }
  | { kind: "kv"; key: string[]; start: number; end: number };

export class TomlScanError extends Error {}

const isWs = (c: string | undefined): boolean => c === " " || c === "\t";
const isBare = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_-]/.test(c);

/** Index just past the next newline at or after `i` (or the end of text). */
function afterEol(text: string, i: number): number {
  const nl = text.indexOf("\n", i);
  return nl === -1 ? text.length : nl + 1;
}

/** Index just past the string opening at `i` (any of the four forms). */
function skipString(text: string, i: number): number {
  const q = text[i]!;
  const triple = text.startsWith(q.repeat(3), i);
  const escapes = q === '"';
  let j = i + (triple ? 3 : 1);
  while (j < text.length) {
    const c = text[j]!;
    if (escapes && c === "\\") {
      j += 2;
      continue;
    }
    if (!triple && c === "\n") throw new TomlScanError("unterminated string");
    if (triple ? text.startsWith(q.repeat(3), j) : c === q) {
      j += triple ? 3 : 1;
      // A multi-line string may end with up to two extra quote characters.
      if (triple) for (let k = 0; k < 2 && text[j] === q; k++) j++;
      return j;
    }
    j++;
  }
  throw new TomlScanError("unterminated string");
}

/** Best-effort unescape of a basic-string key; only compared, never written. */
function decodeBasic(inner: string): string {
  try {
    const v: unknown = JSON.parse(`"${inner}"`);
    return typeof v === "string" ? v : inner;
  } catch {
    return inner;
  }
}

/** Read a dotted key starting at `i`; returns its parts and where it stopped. */
function readKey(text: string, i: number): { key: string[]; end: number } {
  const key: string[] = [];
  let j = i;
  for (;;) {
    while (isWs(text[j])) j++;
    const c = text[j];
    if (c === '"' || c === "'") {
      const end = skipString(text, j);
      const inner = text.slice(j + 1, end - 1);
      key.push(c === '"' ? decodeBasic(inner) : inner);
      j = end;
    } else if (isBare(c)) {
      const start = j;
      while (isBare(text[j])) j++;
      key.push(text.slice(start, j));
    } else {
      throw new TomlScanError(`unexpected character in key at offset ${j}`);
    }
    while (isWs(text[j])) j++;
    if (text[j] !== ".") return { key, end: j };
    j++;
  }
}

/** Index just past the value starting at `i`, its trailing comment and newline. */
function skipValue(text: string, i: number): number {
  let depth = 0;
  let j = i;
  while (j < text.length) {
    const c = text[j]!;
    if (c === '"' || c === "'") {
      j = skipString(text, j);
    } else if (c === "#") {
      j = afterEol(text, j);
      if (depth === 0) return j;
    } else if (c === "\n") {
      j++;
      if (depth === 0) return j;
    } else {
      if (c === "[" || c === "{") depth++;
      if (c === "]" || c === "}") depth--;
      j++;
    }
  }
  return j;
}

export function scanStatements(text: string): TomlStatement[] {
  const out: TomlStatement[] = [];
  let i = text.startsWith("\uFEFF") ? 1 : 0;
  while (i < text.length) {
    const start = i;
    while (isWs(text[i]) || text[i] === "\r") i++;
    const c = text[i];
    if (c === undefined) break;
    if (c === "\n" || c === "#") {
      i = afterEol(text, i);
      continue;
    }
    if (c === "[") {
      const isArray = text[i + 1] === "[";
      const { key, end } = readKey(text, i + (isArray ? 2 : 1));
      const close = isArray ? "]]" : "]";
      if (!text.startsWith(close, end)) throw new TomlScanError(`malformed header at ${start}`);
      i = afterEol(text, end + close.length);
      out.push({ kind: "header", key, isArray, start, end: i });
      continue;
    }
    const { key, end } = readKey(text, i);
    if (text[end] !== "=") throw new TomlScanError(`expected '=' at offset ${end}`);
    i = skipValue(text, end + 1);
    out.push({ kind: "kv", key, start, end: i });
  }
  return out;
}
