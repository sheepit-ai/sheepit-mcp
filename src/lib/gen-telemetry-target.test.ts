import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain .mjs build script, no declarations.
import { bake, validateArming, validateTarget } from "../../scripts/gen-telemetry-target.mjs";

const HOSTS = ["api.sheepit.ai", "api.goatech.ai"];
const pub = "lp_pub_dog_" + "a".repeat(64);
const url = "https://api.sheepit.ai";
const v = (env: Record<string, string>) => validateTarget(env, HOSTS);
const k = "SHEEPIT_PUBLIC_TELEMETRY_KEY";
const u = "SHEEPIT_PUBLIC_TELEMETRY_URL";

describe("gen-telemetry-target validation", () => {
  it("both unset is disarmed; a valid pair is armed with a normalized origin", () => {
    expect(v({})).toEqual({ key: "", url: "" });
    expect(v({ [k]: ` ${pub} `, [u]: "https://api.sheepit.ai/" })).toEqual({ key: pub, url });
    expect(v({ [k]: "si_pub_dog_" + "0".repeat(64), [u]: "https://api.goatech.ai" }).url).toBe(
      "https://api.goatech.ai",
    );
  });

  it.each([
    ["only a key", { [k]: pub }],
    ["only a url", { [u]: url }],
    ["a secret key", { [k]: "lp_sec_dog_" + "a".repeat(64), [u]: url }],
    ["a dev key", { [k]: "si_dev_dog_" + "a".repeat(64), [u]: url }],
    ["a truncated key", { [k]: "lp_pub_dog_abc", [u]: url }],
    ["a pub-prefixed garbage key", { [k]: "lp_pub_" + "x".repeat(70), [u]: url }],
    ["http", { [k]: pub, [u]: "http://api.sheepit.ai" }],
    ["userinfo", { [k]: pub, [u]: "https://user:pw@api.sheepit.ai" }],
    ["a path", { [k]: pub, [u]: "https://api.sheepit.ai/v1" }],
    ["a port", { [k]: pub, [u]: "https://api.sheepit.ai:8443" }],
    ["a query", { [k]: pub, [u]: "https://api.sheepit.ai/?x=1" }],
    ["a host not on the list", { [k]: pub, [u]: "https://evil.example" }],
    ["a look-alike host", { [k]: pub, [u]: "https://api.sheepit.ai.evil.example" }],
    ["not a URL", { [k]: pub, [u]: "nope" }],
  ])("refuses %s", (_n, env) => {
    expect(() => v(env)).toThrow();
  });

  it("bake writes the generated module, and refuses without writing on a bad value", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sheepit-bake-"));
    try {
      const marker = join(dir, "ARMED.md");
      await writeFile(marker, signed(pub));
      const out = join(dir, "g", "telemetry-target.ts");
      bake({ [k]: pub, [u]: url }, out, marker);
      expect(await readFile(out, "utf8")).toContain(
        `{ key: "${pub}", url: "${url}", armed: true }`,
      );
      const bad = join(dir, "bad.ts");
      expect(() => bake({ [k]: pub }, bad, marker)).toThrow();
      await expect(readFile(bad, "utf8")).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const signed = (key: string, over: Record<string, string> = {}) =>
  Object.entries({
    "Armed-by": "Founder Name",
    Date: "2026-12-31",
    "LIA-commit": "0123456789abcdef0123456789abcdef01234567",
    "Key-sha256": sha(key),
    ...over,
  })
    .map(([f, val]) => `${f}: ${val}`)
    .join("\n");

describe("arming marker gate (LIA § 5.1)", () => {
  it("an unset pair bakes disarmed without any marker", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sheepit-bake-"));
    try {
      const out = join(dir, "t.ts");
      expect(bake({}, out, join(dir, "absent.md"))).toEqual({ key: "", url: "", armed: false });
      expect(await readFile(out, "utf8")).toContain(`{ key: "", url: "", armed: false }`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a valid pair WITHOUT the marker fails the build and writes nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sheepit-bake-"));
    try {
      const out = join(dir, "t.ts");
      expect(() => bake({ [k]: pub, [u]: url }, out, join(dir, "absent.md"))).toThrow(
        /PRELOGIN_TELEMETRY_ARMED\.md does not exist/,
      );
      await expect(readFile(out, "utf8")).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("accepts a complete sign-off for this key", () => {
    expect(() => validateArming(pub, signed(pub))).not.toThrow();
  });

  it.each([
    ["an empty file", ""],
    ["no signer", signed(pub, { "Armed-by": "" })],
    ["a bad date", signed(pub, { Date: "soon" })],
    ["a short LIA commit", signed(pub, { "LIA-commit": "abc123" })],
    ["a marker signed for another key", signed("lp_pub_dog_" + "c".repeat(64))],
  ])("refuses %s", (_n, text) => {
    expect(() => validateArming(pub, text)).toThrow(/PRELOGIN_TELEMETRY_ARMED\.md/);
  });

  it("the checked-in generated target is disarmed unless the variables are set", async () => {
    if (process.env[k] || process.env[u]) return;
    const src = await readFile(
      new URL("../generated/telemetry-target.ts", import.meta.url),
      "utf8",
    );
    expect(src).toContain(`{ key: "", url: "", armed: false }`);
  });
});
