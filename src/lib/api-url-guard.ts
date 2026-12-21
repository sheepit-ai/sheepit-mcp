// APIURL-NONASCII: the one guard every CLI path and MCP request runs on an API URL before a key is
// sent to it. Two byte-identical copies, packages/cli/src/lib/api-url-guard.ts and
// packages/mcp/src/lib/api-url-guard.ts (the MCP does not depend on the CLI); change both together.
// scripts/lint-duplicated-sources.mjs fails when they differ.
// Judged on the raw (trimmed) string, before any URL parsing, because the parser rewrites exactly
// the tricks below into another host:
//   - outside printable ASCII (0x21–0x7E): the WHATWG parser IDN-maps the host (UTS-46), so
//     `https://api.sheepit.ai。evil.com` (U+3002) connects to `api.sheepit.ai.evil.com`, and
//     fullwidth `＠／？` fold to the ASCII delimiters. A non-ASCII path is refused by the same rule;
//     an internationalised host is written in its ASCII `xn--` form, which stays allowed.
//   - a `%` in the authority: the parser percent-decodes the host, so `api.sheepit.ai%E3%80%82evil.com`
//     and `api%2esheepit.ai` are other hosts than they read as.
//   - a backslash: read as `/`, so `https://good\@evil` is not what it looks like.
//   - an http(s) URL not written `scheme://authority` (`https:/evil.com` is repaired by the parser).
//   - userinfo (`user:pass@`): the request goes to the host AFTER the `@`. Refused on every path,
//     a typed flag included: a warning printed just before the key is sent protects nobody.
// Messages never echo the URL: the lookalike is the point, and it may carry credentials.

const NON_PRINTABLE_ASCII = /[^\x21-\x7e]/;

/** Why `raw` must not receive a key, or null. A non-http(s) value is left to the caller's parse. */
export function apiUrlRefusal(raw: string): string | null {
  const value = raw.trim();
  if (NON_PRINTABLE_ASCII.test(value)) {
    return (
      "contains a character outside printable ASCII, which can send your key to a different " +
      "host than the one it reads as. Write an internationalised host in its xn-- form."
    );
  }
  if (value.includes("\\")) return "contains a backslash, which the URL parser reads as /.";
  if (!/^https?:/i.test(value)) return null;
  const literal = /^https?:\/\/([^/?#]*)/i.exec(value);
  if (literal === null || literal[1] === "") return "is not written scheme://host.";
  const authority = literal[1]!;
  if (authority.includes("%")) {
    return "has a percent sign in its host, which the URL parser decodes into another host.";
  }
  if (authority.includes("@")) {
    return "contains credentials (user:pass@), which send the key to the host after the @.";
  }
  return null;
}

/** Throws `${label} <reason>` (built by `make`, default `Error`) when `raw` is refused. */
export function assertApiUrl(
  raw: string,
  label: string,
  opts: { make?: (message: string) => Error } = {},
): void {
  const reason = apiUrlRefusal(raw);
  if (reason !== null) throw (opts.make ?? ((m: string) => new Error(m)))(`${label} ${reason}`);
}
