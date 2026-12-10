import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MissingCredentialsError, NoCredentialsError, resolveCredentials } from "./credentials.js";

/**
 * `resolveCredentials` reads from `~/.sheepit/credentials.json` by
 * default. We override $HOME for the duration of each test so the
 * suite doesn't touch the developer's real credentials file.
 */

let originalHome: string | undefined;
let tmpHome: string;

async function writeCredsFile(content: string) {
  await mkdir(join(tmpHome, ".sheepit"), { recursive: true });
  await writeFile(join(tmpHome, ".sheepit", "credentials.json"), content);
}

beforeEach(async () => {
  originalHome = process.env["HOME"];
  tmpHome = await mkdtemp(join(tmpdir(), "sheepit-mcp-test-"));
  process.env["HOME"] = tmpHome;
  delete process.env["SHEEPIT_API_KEY"];
  delete process.env["SHEEPIT_API_URL"];
  delete process.env["SHEEPIT_PROFILE"];
});

afterEach(async () => {
  if (originalHome) process.env["HOME"] = originalHome;
  else delete process.env["HOME"];
  await rm(tmpHome, { recursive: true, force: true });
});

describe("resolveCredentials", () => {
  it("uses SHEEPIT_API_KEY env var when present (no file required)", async () => {
    process.env["SHEEPIT_API_KEY"] = "lp_sec_xxx_abc";
    process.env["SHEEPIT_API_URL"] = "https://sheepit.acme.internal/api";
    const out = await resolveCredentials();
    expect(out.apiKey).toBe("lp_sec_xxx_abc");
    expect(out.apiUrl).toBe("https://sheepit.acme.internal/api");
    expect(out.profileName).toBe("env");
  });

  // 🔴 The env fast path must never supply a host of its own. It used to
  // default to api.sheepit.ai, so a self-hosted operator who exported
  // SHEEPIT_API_KEY in a script and omitted SHEEPIT_API_URL sent their
  // install's secret key to OUR servers, silently, on the first call.
  it("refuses SHEEPIT_API_KEY without SHEEPIT_API_URL (no hosted default)", async () => {
    process.env["SHEEPIT_API_KEY"] = "lp_sec_selfhosted_abc";
    await expect(resolveCredentials()).rejects.toBeInstanceOf(MissingCredentialsError);
    await expect(resolveCredentials()).rejects.toThrow(/SHEEPIT_API_URL/);
  });

  // An empty or whitespace value is an UNSET value, not an instruction to use
  // the origin. The CLI shipped exactly this defect once (`--host ""` was
  // falsy and discarded an intent the operator had expressed), so pin it:
  // a falsy env var must fail loud, never fall through to a default.
  it.each(["", "   "])("treats SHEEPIT_API_URL=%j as absent and refuses", async (value) => {
    process.env["SHEEPIT_API_KEY"] = "lp_sec_selfhosted_abc";
    process.env["SHEEPIT_API_URL"] = value;
    await expect(resolveCredentials()).rejects.toThrow(/SHEEPIT_API_URL/);
  });

  it.each([
    ["api.sheepit.ai", /not a valid absolute URL/],
    ["ftp://h/api", /must start with http/],
    ["\u200b", /SHEEPIT_API_URL/],
    ["https://sheepit.acme.internal@evil.example/api", /credentials \(user:pass@\)/],
  ])("rejects SHEEPIT_API_URL=%j", async (value, matcher) => {
    process.env["SHEEPIT_API_KEY"] = "lp_sec_selfhosted";
    process.env["SHEEPIT_API_URL"] = value;
    await expect(resolveCredentials()).rejects.toThrow(matcher);
  });

  // Property, not a call-count: whatever the env holds, the resolver must not
  // invent our hosted host. Falsifies any future "be helpful" default.
  it("never returns api.sheepit.ai unless the operator asked for it", async () => {
    process.env["SHEEPIT_API_KEY"] = "lp_sec_xxx_abc";
    for (const url of [undefined, "", "https://sheepit.acme.internal/api"]) {
      if (url === undefined) delete process.env["SHEEPIT_API_URL"];
      else process.env["SHEEPIT_API_URL"] = url;
      const out = await resolveCredentials().catch(() => null);
      expect(out?.apiUrl ?? "").not.toContain("api.sheepit.ai");
    }
  });

  it("respects SHEEPIT_API_URL when env-key path is taken", async () => {
    process.env["SHEEPIT_API_KEY"] = "lp_sec_xxx_abc";
    process.env["SHEEPIT_API_URL"] = "https://api.staging.sheepit.ai";
    const out = await resolveCredentials();
    expect(out.apiUrl).toBe("https://api.staging.sheepit.ai");
  });

  it("throws MissingCredentialsError with install guidance when file is missing", async () => {
    await expect(resolveCredentials()).rejects.toBeInstanceOf(MissingCredentialsError);
    await expect(resolveCredentials()).rejects.toThrow(/sheepit login/);
  });

  it("the missing-file advice is agent-safe: device flow, no input, never 'opens a browser'", async () => {
    const msg = await resolveCredentials().then(
      () => "",
      (e: Error) => e.message,
    );
    expect(msg).toContain("login --device --no-input --source mcp");
    expect(msg).not.toMatch(/opens a browser/);
    expect(msg).toMatch(/opens nothing on this machine/);
  });

  it("throws when credentials file is malformed JSON", async () => {
    await writeCredsFile("not-json");
    await expect(resolveCredentials()).rejects.toBeInstanceOf(MissingCredentialsError);
  });

  it("returns the `current` profile by default", async () => {
    await writeCredsFile(
      JSON.stringify({
        current: "prod",
        profiles: {
          prod: { apiKey: "lp_sec_a", apiUrl: "https://api.sheepit.ai", projectSlug: "p1" },
          dev: { apiKey: "lp_sec_b", apiUrl: "https://api.sheepit.ai" },
        },
      }),
    );
    const out = await resolveCredentials();
    expect(out.apiKey).toBe("lp_sec_a");
    expect(out.profileName).toBe("prod");
    expect(out.projectSlug).toBe("p1");
  });

  it("respects SHEEPIT_PROFILE override", async () => {
    await writeCredsFile(
      JSON.stringify({
        current: "prod",
        profiles: {
          prod: { apiKey: "lp_sec_a", apiUrl: "https://api.sheepit.ai" },
          dev: { apiKey: "lp_sec_b", apiUrl: "https://api.sheepit.ai" },
        },
      }),
    );
    process.env["SHEEPIT_PROFILE"] = "dev";
    const out = await resolveCredentials();
    expect(out.apiKey).toBe("lp_sec_b");
    expect(out.profileName).toBe("dev");
  });

  it("throws with helpful message when the requested profile doesn't exist", async () => {
    await writeCredsFile(
      JSON.stringify({
        current: "prod",
        profiles: { prod: { apiKey: "lp_sec_a", apiUrl: "https://api.sheepit.ai" } },
      }),
    );
    process.env["SHEEPIT_PROFILE"] = "ghost";
    await expect(resolveCredentials()).rejects.toThrow(/Profile "ghost" not found/);
  });

  it("ignores legacy GOATECH_* env vars after the rename (hard cutover)", async () => {
    // Pre-rename clients that still set GOATECH_API_KEY get the same
    // MissingCredentialsError they would have seen with nothing set —
    // there is intentionally no fallback. Re-set as SHEEPIT_*.
    process.env["GOATECH_API_KEY"] = "lp_sec_legacy";
    process.env["GOATECH_PROFILE"] = "legacy";
    await expect(resolveCredentials()).rejects.toBeInstanceOf(MissingCredentialsError);
    delete process.env["GOATECH_API_KEY"];
    delete process.env["GOATECH_PROFILE"];
  });

  it("never falls back to ~/.goatech/credentials.json (hard cutover — security N-1)", async () => {
    // A user who upgraded the package but didn't move their creds file
    // gets MissingCredentialsError; we must NOT silently keep using
    // the old path or a future "be helpful" patch could silently
    // reintroduce the cross-tenant-id-leak the rename was designed to
    // close.
    await mkdir(join(tmpHome, ".goatech"), { recursive: true });
    await writeFile(
      join(tmpHome, ".goatech", "credentials.json"),
      JSON.stringify({
        current: "prod",
        // Deliberately still `api.goatech.ai`: this is the CONTENT of a legacy
        // `~/.goatech/credentials.json` written by a pre-rename CLI. Flipping it
        // to sheepit.ai would stop the fixture representing what is actually on
        // disk. Not a missed site in the api.sheepit.ai sweep.
        profiles: { prod: { apiKey: "lp_sec_legacy", apiUrl: "https://api.goatech.ai" } },
      }),
    );
    await expect(resolveCredentials()).rejects.toBeInstanceOf(MissingCredentialsError);
    await expect(resolveCredentials()).rejects.toThrow(/sheepit login/);
  });
});

// Mirror of the CLI's `resolveProfile` whitespace test. Older published CLIs stored a `--key`
// value raw, so credentials.json files with padding exist in the wild; untrimmed, the value
// reaches `Authorization: Bearer ${apiKey}` in api-client.ts and 401s on every call.
describe("resolveCredentials — whitespace in credentials.json", () => {
  const KEY = `lp_sec_abc_${"a".repeat(64)}`;

  it.each([
    ["leading space", ` ${KEY}`],
    ["trailing newline", `${KEY}\n`],
  ])("returns the trimmed key when the stored value has %s", async (_label, stored) => {
    await writeCredsFile(
      JSON.stringify({
        current: "acme",
        profiles: { acme: { apiKey: stored, apiUrl: "https://sheepit.acme.internal" } },
      }),
    );
    const creds = await resolveCredentials();
    expect(creds.apiKey).toBe(KEY);
    expect(`Bearer ${creds.apiKey}`).toBe(`Bearer ${KEY}`);
  });
});

describe("resolveCredentials: broken env is malformed, not unconfigured (#2030 F6; blank key = unset since F4)", () => {
  it.each(["", "   ", "\t\n"])(
    "blank SHEEPIT_API_KEY %j with no credentials file is unset, i.e. unconfigured (F4)",
    async (blank) => {
      process.env["SHEEPIT_API_KEY"] = blank;
      await expect(resolveCredentials()).rejects.toBeInstanceOf(NoCredentialsError);
    },
  );

  it("a blank key with SHEEPIT_API_URL set is still the URL-without-key error", async () => {
    process.env["SHEEPIT_API_KEY"] = " ";
    process.env["SHEEPIT_API_URL"] = "https://sheepit.acme.internal/api";
    const err = await resolveCredentials().catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(NoCredentialsError);
    expect((err as Error).message).toContain("SHEEPIT_API_URL is set but SHEEPIT_API_KEY is not");
  });

  it("SHEEPIT_API_URL without a key and with no credentials file", async () => {
    process.env["SHEEPIT_API_URL"] = "https://sheepit.acme.internal/api";
    const err = await resolveCredentials().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MissingCredentialsError);
    expect(err).not.toBeInstanceOf(NoCredentialsError);
    expect((err as Error).message).toContain("SHEEPIT_API_URL");
  });

  it("a clean environment with no file is still the unconfigured case", async () => {
    await expect(resolveCredentials()).rejects.toBeInstanceOf(NoCredentialsError);
  });

  it("a blank key does not break a working credentials file", async () => {
    process.env["SHEEPIT_API_KEY"] = " ";
    await writeCredsFile(
      JSON.stringify({
        current: "p",
        profiles: {
          p: { apiKey: "lp_sec_abc_" + "0".repeat(64), apiUrl: "https://api.sheepit.ai" },
        },
      }),
    );
    await expect(resolveCredentials()).resolves.toMatchObject({ profileName: "p" });
  });
});
