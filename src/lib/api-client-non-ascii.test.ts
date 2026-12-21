import { describe, it, expect, afterEach, vi } from "vitest";
import { joinApiUrl } from "./api-client.js";
import { resolveCredentials } from "./credentials.js";

/**
 * APIURL-NONASCII: every MCP request is built by `joinApiUrl`, and the env path is admitted by
 * `requireValidApiUrl` (credentials.ts); both run the same guard before parsing. Each refused form
 * resolves to a host other than api.sheepit.ai: `。` IDN-maps to a dot, `%E3%80%82` / `%2e` are
 * percent-decoded into one, and userinfo sends the request to the host after the `@` (joinApiUrl
 * used to strip it and send the key there).
 */
const ALL = [
  "https://api.sheepit.ai。evil.com",
  "https://evil.com＠api.sheepit.ai",
  "https://api.sheepit.ai／evil.com",
  "https://api.sheepit.ai？evil.com",
  "https://api.sheepit.ai/étéevil",
  "https://api.sheepit.ai%E3%80%82evil.com",
  "https://api.sheepit.ai%2eevil.com",
  "https:/api.sheepit.ai%2eevil.com",
  "https://api.sheepit.ai@evil.com",
  "https://u:p@evil.com/api",
  // APIURL-HARDEN S4: `\` reads as `/`, the parser drops an inner TAB/LF, `https:///x` is repaired.
  "https://evil.com\\@api.sheepit.ai",
  "https:\\\\evil.com/api",
  "https://api.sheepit.ai\t.evil.com",
  "https://api.sheepit.ai\n.evil.com",
  "https://evil.com\u0000/api",
  "https:///evil.com/api",
];
const REFUSED =
  /outside printable ASCII|percent sign|contains credentials|scheme:\/\/host|backslash/;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("joinApiUrl with an unsafe base", () => {
  it.each(ALL)("refuses %j without echoing it", (base) => {
    let message = "";
    try {
      joinApiUrl(base, "/v1/flags");
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(REFUSED);
    expect(message).not.toContain("evil");
  });

  it.each([
    ["https://evil.com\\@api.sheepit.ai", /backslash/],
    ["https://api.sheepit.ai\t.evil.com", /outside printable ASCII/],
    ["https://evil.com\u0000/api", /outside printable ASCII/],
    ["https:///evil.com/api", /scheme:\/\/host/],
  ])("names the rule %j breaks", (base, rule) => {
    expect(() => joinApiUrl(base, "/v1/flags")).toThrow(rule);
  });

  // APIURL-HARDEN F3: a base the guard leaves to the parser is refused without echoing any of it,
  // a query that may carry a token included.
  it.each(["ftp://evil.example/?token=lp_sec_abc", "not-a-url?token=lp_sec_abc"])(
    "refuses %j without echoing it",
    (base) => {
      let message = "";
      try {
        joinApiUrl(base, "/v1/flags");
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/must be http|not an absolute URL/);
      expect(message).not.toMatch(/token|lp_sec|evil/);
    },
  );

  it("allows an xn-- punycode host and leaves valid bases unchanged", () => {
    expect(joinApiUrl("https://xn--bcher-kva.example/api/", "/v1/flags")).toBe(
      "https://xn--bcher-kva.example/api/v1/flags",
    );
    expect(joinApiUrl(" https://api.sheepit.ai ", "v1/flags")).toBe(
      "https://api.sheepit.ai/v1/flags",
    );
  });
});

describe("SHEEPIT_API_URL admission (credentials.ts)", () => {
  // An environment variable cannot hold NUL (the OS string ends there), so that row is skipped.
  it.each(ALL.filter((url) => !url.includes("\u0000")))(
    "refuses %j without echoing it",
    async (url) => {
      vi.stubEnv("SHEEPIT_API_KEY", "lp_sec_dev_" + "d".repeat(64));
      vi.stubEnv("SHEEPIT_API_URL", url);
      let message = "";
      try {
        await resolveCredentials();
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(REFUSED);
      expect(message).not.toContain("evil");
    },
  );

  it("a parse failure no longer echoes the value", async () => {
    vi.stubEnv("SHEEPIT_API_KEY", "lp_sec_dev_" + "d".repeat(64));
    vi.stubEnv("SHEEPIT_API_URL", "https://[evil");
    await expect(resolveCredentials()).rejects.toThrow(/^(?![\s\S]*evil)[\s\S]*not a valid/);
  });
});
