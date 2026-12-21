import { describe, it, expect } from "vitest";
import { joinApiUrl } from "./api-client.js";

/**
 * A self-hosted Sheepit install is served at `<origin>/api` — Caddy routes
 * `/api/*` to Fastify and STRIPS the prefix (deploy/byoc/Caddyfile). So the
 * base URL an operator configures carries a path, and every request has to be
 * appended to it.
 *
 * `new URL(path, base)` does NOT do that. A root-relative path resolves
 * against the ORIGIN and silently discards the base path. Hosted
 * (`https://api.sheepit.ai`) has no base path, so the bug is invisible there
 * and 100% fatal on a self-hosted install: every tool call lands on the
 * Next.js dashboard and returns an HTML 404, which reads as "bad key" or "API
 * down" rather than "wrong path".
 *
 * This pins the join. It is the same defect the CLI shipped and fixed; MCP
 * reads the same `~/.sheepit/credentials.json`, so an operator who ran
 * `sheepit login --host …` successfully would still have had every MCP tool
 * fail against that install.
 */
// Pins the REAL implementation, not a copy. An earlier draft of this file
// re-implemented the join locally — which would have passed forever while
// api-client.ts regressed. That is the same tautology that let a corrupted
// build-meta.ts ship green earlier today.
const buildUrl = (path: string, apiUrl: string): string =>
  new URL(joinApiUrl(apiUrl, path)).toString();

describe("api-client base path", () => {
  it("preserves a base path on a self-hosted install", () => {
    expect(buildUrl("/v1/flags", "https://sheepit.acme.internal/api")).toBe(
      "https://sheepit.acme.internal/api/v1/flags",
    );
  });

  it("is byte-identical to the old behaviour on hosted (no base path)", () => {
    const url = "https://api.sheepit.ai";
    expect(buildUrl("/v1/flags", url)).toBe(new URL("/v1/flags", url).toString());
  });

  it("tolerates a trailing slash on the configured base", () => {
    expect(buildUrl("/v1/flags", "https://h/api/")).toBe("https://h/api/v1/flags");
    expect(buildUrl("/v1/flags", "https://h/api///")).toBe("https://h/api/v1/flags");
  });

  it("tolerates a path given without a leading slash", () => {
    expect(buildUrl("v1/flags", "https://h/api")).toBe("https://h/api/v1/flags");
  });

  it("🔴 documents the exact bug: new URL() drops the base path", () => {
    // If this ever stops being true, the workaround above can be simplified.
    expect(new URL("/v1/flags", "https://h/api").toString()).toBe("https://h/v1/flags");
  });

  // ── Parity with the CLI's url() in packages/cli/src/lib/api.ts ──────────
  // Both clients read the same ~/.sheepit/credentials.json. The CLI strips
  // these at WRITE time (normalizeOrigin in commands/auth.ts), but
  // SHEEPIT_API_URL bypasses that (credentials.ts), so the join itself has to
  // be defensive or the two clients disagree about the same install.

  it("strips a query string off the base instead of folding the path into it", () => {
    // Mutation check: with a raw-string join this returns
    // "https://h/api?x/v1/flags" — path "/api", query "x/v1/flags".
    expect(buildUrl("/v1/flags", "https://h/api?x")).toBe("https://h/api/v1/flags");
  });

  it("strips a fragment off the base", () => {
    expect(buildUrl("/v1/flags", "https://h/api#frag")).toBe("https://h/api/v1/flags");
  });

  // APIURL-NONASCII: stripping it sent the key to the host after the `@`; it is refused now.
  it("refuses userinfo on the base instead of stripping it", () => {
    expect(() => buildUrl("/v1/flags", "https://user:pass@h/api")).toThrow(/contains credentials/);
  });

  it("throws on an absolute URL passed as a path rather than mis-routing it", () => {
    expect(() => joinApiUrl("https://h/api", "https://evil.example/x")).toThrow(/must be relative/);
  });

  // ── Safety properties (added after the security review of this PR) ────────
  // These pin what a future refactor back to `new URL(rel, b)` would break.
  // Each was demonstrated end-to-end against a live listener during review.

  it("🔴 keeps a protocol-relative path on the SAME origin", () => {
    // The absolute-URL guard deliberately does NOT match "//evil/x" (no scheme).
    // That is safe only because the authority is already consumed by `b`.
    expect(new URL(joinApiUrl("https://h/api", "//evil.example/x")).host).toBe("h");
    expect(new URL(joinApiUrl("https://h", "//evil.example/x")).host).toBe("h");
    expect(new URL(joinApiUrl("https://h/api", "///evil.example/x")).host).toBe("h");
  });

  it("🔴 rejects dot-segment traversal instead of leaving the base path", () => {
    // Verified against a real server: `/../v1/flags` reached GET /v1/flags and
    // `/%2e%2e/dashboard` reached GET /dashboard, both carrying the bearer token.
    // On BYOC that hands a `lp_sec_` key to the Next.js dashboard.
    expect(() => joinApiUrl("http://h/api", "/../v1/flags")).toThrow(/must not traverse/);
    // Rejected by the separator guard rather than the containment one — which
    // guard fires is an implementation detail; that it is REJECTED is the property.
    expect(() => joinApiUrl("http://h/api", "/%2e%2e/dashboard")).toThrow(
      /must not traverse|separators/,
    );
    expect(() => joinApiUrl("http://h/api", "/a/../../b")).toThrow(/must not traverse/);
  });

  it("does not reject a path that merely CONTAINS dots", () => {
    expect(joinApiUrl("https://h/api", "/v1/flags/my..flag")).toBe(
      "https://h/api/v1/flags/my..flag",
    );
    expect(joinApiUrl("https://h/api", "/v1/a.b.c")).toBe("https://h/api/v1/a.b.c");
  });

  it("🔴 rejects a non-http(s) base rather than composing garbage", () => {
    // `parsed.origin` is the literal "null" for these, so the old code returned
    // e.g. "null/tmp/x/v1/flags" and let the caller's new URL() decide.
    expect(() => joinApiUrl("file:///tmp/x", "/v1/flags")).toThrow(/must be http/);
    expect(() => joinApiUrl("ws://h/api", "/v1/flags")).toThrow(/must be http/);
    expect(() => joinApiUrl("blob:https://evil.example/x", "/v1/flags")).toThrow(/must be http/);
  });

  it("names the offending value on the most likely operator typo", () => {
    // `new URL("localhost:18080")` SUCCEEDS, reading "localhost:" as a scheme,
    // so this lands in the protocol check, not the parse catch.
    expect(() => joinApiUrl("localhost:18080", "/v1/flags")).toThrow(/localhost:18080/);
  });

  it("fails closed on a malformed base rather than falling back to a default", () => {
    expect(() => joinApiUrl("not a url", "/v1/flags")).toThrow(/Invalid API base URL/);
  });

  // ── Adversarial review of THIS PR falsified the first traversal guard ─────

  it("🔴 rejects a BACKSLASH escape (blacklisting '..' alone was falsified)", () => {
    // `rel.split("/")` never sees a ".." segment, but `new URL()` converts \ to /
    // for special schemes and THEN collapses the dots — so the escape happened
    // one frame downstream of the guard. Computed before the fix:
    //   joinApiUrl("http://h/api", "/a/..\\..\\dashboard") -> new URL(...).pathname === "/dashboard"
    expect(() => joinApiUrl("http://h/api", "/a/..\\..\\dashboard")).toThrow(/separators/);
    expect(() => joinApiUrl("http://h/api", "\\..\\..\\dashboard")).toThrow(/separators/);
    expect(() => joinApiUrl("http://h/api", "/v1\\..\\..\\dashboard")).toThrow(/separators/);
  });

  it("🔴 rejects %2f, which new URL leaves literal for a proxy to decode", () => {
    // Caddy's `handle_path /api/*` picks the SERVICE, so a %2f it decodes back
    // to "/" before routing re-opens the hole downstream of this process.
    expect(() => joinApiUrl("http://h/api", "/..%2F..%2Fadmin")).toThrow(/separators/);
    expect(() => joinApiUrl("http://h/api", "/..%2f..%2fadmin")).toThrow(/separators/);
  });

  it("🔴 asserts CONTAINMENT, not just the absence of known bad patterns", () => {
    // The property the blacklist is a proxy for: whatever slips through, the
    // resolved path must still live under the base path.
    const ok = joinApiUrl("https://h/sheepit/api", "/v1/flags");
    expect(new URL(ok).pathname.startsWith("/sheepit/api/")).toBe(true);
  });

  it("🔴 never echoes userinfo back in an error the model can see", () => {
    // index.ts surfaces err.message to the model as tool output. The first
    // version of these two guards interpolated the raw base, password included.
    for (const bad of ["ws://ops:sekret@h/api", "http://ops:sekret@h:99999/api"]) {
      expect(() => joinApiUrl(bad, "/v1/flags")).toThrow();
      try {
        joinApiUrl(bad, "/v1/flags");
      } catch (e) {
        expect((e as Error).message).not.toContain("sekret");
      }
    }
  });

  it("keeps a deeper base path intact", () => {
    expect(buildUrl("/v1/flags", "https://h/sheepit/api")).toBe("https://h/sheepit/api/v1/flags");
  });
});
