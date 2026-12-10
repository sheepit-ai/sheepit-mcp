import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError } from "../lib/api-client.js";
import {
  readStickyEnvironment,
  resolveCredentials,
  writeStickyEnvironment,
  type StickyEnvironment,
} from "../lib/credentials.js";
import { createEnvironmentResolver } from "../lib/environments.js";
import { DEV, ENVIRONMENTS, PRD, STG, directoryApi } from "../lib/environments.test-support.js";
import type { Tool } from "./define.js";
import { buildEnvironmentTools } from "./environments.js";
import { buildDashboardTools } from "./dashboards.js";
import { buildReleaseTools } from "./releases.js";
import { buildCampaignTools } from "./campaigns.js";
import { buildRuleTools } from "./rules.js";
import { buildExperimentTools } from "./experiments.js";

/**
 * The sticky (global) environment: per-call > global > nothing sent. Regression guard for
 * `lib/environments.ts` (revert it to origin/main and the resolution-order tests go red) and
 * for the `credentials.ts` boundary (a corrupt file is "no global", never a thrown tool call).
 */

const RELEASE = "77777777-7777-4777-8777-777777777777";
const QUERY = {
  kind: "timeseries",
  event: "signup",
  interval: "day",
  range: { kind: "relative", last: "7d" },
};
const text = (r: { content: Array<{ text: string }> }) => r.content[0]!.text;
const setSticky =
  (slug: string | undefined): (() => Promise<StickyEnvironment>) =>
  async () =>
    slug === undefined ? { kind: "none" } : { kind: "set", slug };

function resolverWith(sticky?: () => Promise<StickyEnvironment>) {
  const { api, get } = directoryApi();
  return { api, get, environments: createEnvironmentResolver(api, sticky ? { sticky } : {}) };
}

describe("resolution order, one test per fallback mode", () => {
  it('"key": per-call beats global, global beats the key default, absent sends nothing', async () => {
    const { environments } = resolverWith(setSticky("stg"));
    const perCall = await environments.select({ environment: "dev" }, "key");
    expect(perCall).toMatchObject({ ok: true, scope: { kind: "one", send: DEV } });
    const perCallId = await environments.select({ environment_id: PRD }, "key");
    expect(perCallId).toMatchObject({ ok: true, scope: { kind: "one", send: PRD } });
    const global = await environments.select({}, "key");
    expect(global).toMatchObject({ ok: true, scope: { kind: "one", send: STG } });

    const bare = resolverWith().environments;
    const absent = await bare.select({}, "key");
    expect(absent).toMatchObject({ ok: true, scope: { kind: "one", send: undefined } });
  });

  it('"all": global narrows to one environment; an explicit null still means every one', async () => {
    const { environments } = resolverWith(setSticky("stg"));
    expect(await environments.select({}, "all")).toMatchObject({
      ok: true,
      scope: { kind: "one", send: STG },
    });
    expect(await environments.select({ environment: "dev" }, "all")).toMatchObject({
      scope: { kind: "one", send: DEV },
    });
    expect(await environments.select({ environment_id: null }, "all")).toMatchObject({
      ok: true,
      scope: { kind: "all" },
    });
    expect(await resolverWith().environments.select({}, "all")).toMatchObject({
      ok: true,
      scope: { kind: "all" },
    });
  });

  it('"required": a saved global satisfies it; with neither, the call is refused', async () => {
    expect(await resolverWith(setSticky("stg")).environments.select({}, "required")).toMatchObject({
      ok: true,
      scope: { kind: "one", send: STG },
    });
    expect(
      await resolverWith(setSticky("stg")).environments.select({ environment: "dev" }, "required"),
    ).toMatchObject({ scope: { send: DEV } });
    const none = await resolverWith().environments.select({}, "required");
    expect(none.ok).toBe(false);
  });

  it("{ sticky: false } ignores the global but still honours the call's own value", async () => {
    const { environments } = resolverWith(setSticky("stg"));
    expect(await environments.select({}, "all", { sticky: false })).toMatchObject({
      scope: { kind: "all" },
    });
    expect(
      await environments.select({ environment: "dev" }, "all", { sticky: false }),
    ).toMatchObject({ scope: { send: DEV } });
  });

  it("a saved slug the project does not have is refused by name, never read as Production", async () => {
    const res = await resolverWith(setSticky("qa")).environments.select({}, "key");
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.result.content[0]!.text).toContain("Your saved default environment `qa` is not");
    expect(res.result.content[0]!.text).toContain("environment_use");
  });

  it("a non-slug value in the profile is refused by name too", async () => {
    const res = await resolverWith(async () => ({ kind: "invalid" })).environments.select(
      {},
      "all",
    );
    expect(res.ok).toBe(false);
  });

  it("a sticky source that throws is 'no global', never a failed call", async () => {
    const { environments } = resolverWith(async () => {
      throw new Error("EIO");
    });
    expect(await environments.select({}, "all")).toMatchObject({
      ok: true,
      scope: { kind: "all" },
    });
  });
});

function tools(sticky: () => Promise<StickyEnvironment>, write = vi.fn(async () => {})) {
  const { api, get } = directoryApi(ENVIRONMENTS, {
    [`/v1/releases/${RELEASE}`]: {
      data: { id: RELEASE, version: "2.4.0", platform: "ios", environment_id: DEV },
    },
    [`/v1/releases/${RELEASE}/health`]: new ApiError(404, "NOT_FOUND", "no snapshot"),
  });
  const environments = createEnvironmentResolver(api, { sticky });
  const deps = { api, environments };
  const all: Tool[] = [
    ...buildEnvironmentTools({ environments, profileName: "p", write }),
    ...buildDashboardTools(deps),
    ...buildReleaseTools(deps),
    ...buildCampaignTools(deps),
    ...buildExperimentTools(deps),
  ];
  return {
    api,
    get,
    write,
    tool: (name: string) => all.find((t) => t.name === name)!,
    post: api.post as ReturnType<typeof vi.fn>,
  };
}

const healthQuery = (get: ReturnType<typeof tools>["get"]) =>
  get.mock.calls.find((c) => String(c[0]).endsWith("/health"))![1];

describe("on the wire", () => {
  beforeEach(() => vi.clearAllMocks());

  it("nothing set: insights_query carries no environment_id (byte-identical to before)", async () => {
    const { tool, post } = tools(setSticky(undefined));
    post.mockResolvedValue({ data: { kind: "timeseries", interval: "day", series: [] } });
    await tool("insights_query").handler({ query: QUERY });
    expect(post.mock.calls[0]![1]).toEqual({ query: QUERY });
  });

  it("global set: insights_query sends it; a per-call slug overrides it", async () => {
    const { tool, post } = tools(setSticky("stg"));
    post.mockResolvedValue({ data: { kind: "timeseries", interval: "day", series: [] } });
    await tool("insights_query").handler({ query: QUERY });
    expect(post.mock.calls[0]![1]).toEqual({ query: QUERY, environment_id: STG });
    await tool("insights_query").handler({ query: QUERY, environment: "dev" });
    expect(post.mock.calls[1]![1]).toEqual({ query: QUERY, environment_id: DEV });
  });

  it("🔴 release_health: the global is NOT sent; only a per-call value is (#1366)", async () => {
    const { tool, get } = tools(setSticky("stg"));
    await tool("release_health").handler({ release_id: RELEASE, window_minutes: 60 });
    expect(healthQuery(get)).toEqual({ window_minutes: 60 });
    expect(healthQuery(get)).not.toHaveProperty("environment_id");

    get.mockClear();
    await tool("release_health").handler({
      release_id: RELEASE,
      window_minutes: 60,
      environment: "dev",
    });
    expect(healthQuery(get)).toMatchObject({ environment_id: DEV });
  });

  it("🔴 campaign_create (a write defaulting to every environment) ignores the saved global", async () => {
    const { tool, post } = tools(setSticky("stg"));
    post.mockResolvedValue({ data: { id: "c1", key: "k1", name: "K" } });
    await tool("campaign_create").handler({ key: "k1", name: "K" });
    expect(post.mock.calls[0]![1]).not.toHaveProperty("environment_id");
    await tool("campaign_create").handler({ key: "k2", name: "K", environment: "dev" });
    expect(post.mock.calls[1]![1]).toMatchObject({ environment_id: DEV });
  });

  it("🔴 rule writes pass { sticky: false } to select, so the early return is not the only guard", async () => {
    const { api } = directoryApi();
    const real = createEnvironmentResolver(api, { sticky: setSticky("stg") });
    const select = vi.fn(real.select);
    const rules = buildRuleTools({ api, environments: { ...real, select } });
    (api.post as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { id: "r1", flags: [] } });
    (api.patch as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { id: "r1", flags: [] } });
    const F = "99999999-9999-4999-8999-999999999999";
    const flags = [{ flag_id: F, value: true }];
    await rules
      .find((t) => t.name === "rule_create")!
      .handler({ name: "r", flags, environment_id: null });
    await rules.find((t) => t.name === "rule_update")!.handler({ id: F, environment_id: null });
    expect(select.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const c of select.mock.calls) expect(c[2]).toEqual({ sticky: false });
  });

  it("experiment_create: a saved global satisfies the required environment", async () => {
    const { tool, post } = tools(setSticky("stg"));
    post.mockResolvedValue({ data: { id: "e1", key: "x", name: "X", status: "draft" } });
    await tool("experiment_create").handler({
      key: "checkout_copy",
      name: "Checkout copy",
      flag_key: "checkout_copy",
      variants: [
        { key: "control", name: "Control", is_control: true, weight: 50 },
        { key: "b", name: "B", is_control: false, weight: 50 },
      ],
      metrics: [
        { name: "Purchases", event_name: "purchase", metric_type: "conversion", is_primary: true },
      ],
    });
    expect(post.mock.calls[0]![1]).toMatchObject({ environment_id: STG });
  });

  it("environment_list reports the key's default and the active (global) environment", async () => {
    const { tool } = tools(setSticky("stg"));
    const res = await tool("environment_list").handler({});
    expect(res.structuredContent).toMatchObject({
      default_environment_id: PRD,
      active_environment: { id: STG, slug: "stg", source: "global" },
    });
    expect(text(res)).toContain("the global default you saved");
  });
});

describe("environment_use", () => {
  it("validates the slug online, then saves it", async () => {
    const { tool, write } = tools(setSticky(undefined));
    const res = await tool("environment_use").handler({ environment: "stg" });
    expect(res.isError).toBeUndefined();
    expect(write).toHaveBeenCalledWith("p", "stg");
    expect(res.structuredContent).toEqual({ environment: "stg", verified: true });
  });

  it("an unknown slug is refused, lists the valid ones, and writes nothing", async () => {
    const { tool, write } = tools(setSticky(undefined));
    const res = await tool("environment_use").handler({ environment: "qa" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("Nothing was changed");
    expect(text(res)).toContain("Staging (stg)");
    expect(write).not.toHaveBeenCalled();
  });

  it("a directory this key cannot read saves anyway and says it could not check", async () => {
    const { tool, write, get } = tools(setSticky(undefined));
    get.mockRejectedValue(new ApiError(403, "FORBIDDEN", "dev key"));
    const res = await tool("environment_use").handler({ environment: "stg" });
    expect(write).toHaveBeenCalledWith("p", "stg");
    expect(text(res)).toContain("Could not check it");
    expect(res.structuredContent).toEqual({ environment: "stg", verified: false });
  });

  it("clear removes it without a directory call", async () => {
    const { tool, write, get } = tools(setSticky("stg"));
    const res = await tool("environment_use").handler({ clear: true });
    expect(write).toHaveBeenCalledWith("p", undefined);
    expect(get).not.toHaveBeenCalled();
    expect(res.structuredContent).toEqual({ environment: null, verified: true });
  });

  it("needs exactly one of environment / clear", async () => {
    const { tool, write } = tools(setSticky(undefined));
    expect((await tool("environment_use").handler({})).isError).toBe(true);
    expect(
      (await tool("environment_use").handler({ environment: "stg", clear: true })).isError,
    ).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it("a write failure is a refusal, not a throw", async () => {
    const { tool } = tools(
      setSticky(undefined),
      vi.fn(async () => {
        throw new Error("EACCES");
      }),
    );
    const res = await tool("environment_use").handler({ environment: "stg" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("Could not save the change");
  });
});

describe("the credentials file", () => {
  let home: string;
  let homeBefore: string | undefined;
  const file = () => join(home, ".sheepit", "credentials.json");
  const profile = (extra: Record<string, unknown> = {}) => ({
    apiKey: "lp_sec_x",
    apiUrl: "https://a.example",
    ...extra,
  });
  const seed = async (doc: unknown) => {
    await mkdir(join(home, ".sheepit"), { recursive: true });
    await writeFile(file(), typeof doc === "string" ? doc : JSON.stringify(doc));
  };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "sheepit-mcp-sticky-"));
    homeBefore = process.env["HOME"];
    process.env["HOME"] = home;
    delete process.env["SHEEPIT_API_KEY"];
    delete process.env["SHEEPIT_PROFILE"];
  });
  afterEach(async () => {
    if (homeBefore) process.env["HOME"] = homeBefore;
    await rm(home, { recursive: true, force: true });
  });

  it("reads the field at startup and live", async () => {
    await seed({ current: "p", profiles: { p: profile({ environment: "stg" }) } });
    expect((await resolveCredentials()).environment).toBe("stg");
    expect(await readStickyEnvironment("p")).toEqual({ kind: "set", slug: "stg" });
  });

  it("no field: the resolved credential has no `environment` key at all", async () => {
    await seed({ current: "p", profiles: { p: profile() } });
    expect(await resolveCredentials()).not.toHaveProperty("environment");
    expect(await readStickyEnvironment("p")).toEqual({ kind: "none" });
  });

  it.each([
    ["not JSON", "{ nope"],
    ["empty file", ""],
    ["wrong shape", JSON.stringify({ profiles: 7 })],
    ["profile missing", JSON.stringify({ current: "x", profiles: {} })],
  ])("🔴 a corrupt file (%s) is 'no global' and never throws", async (_n, content) => {
    await seed(content);
    await expect(readStickyEnvironment("p")).resolves.toEqual({ kind: "none" });
  });

  it("a missing file is 'no global'", async () => {
    await expect(readStickyEnvironment("p")).resolves.toEqual({ kind: "none" });
  });

  it("a stored non-slug is 'invalid', not 'none'", async () => {
    await seed({ current: "p", profiles: { p: profile({ environment: "Not A Slug" }) } });
    expect(await readStickyEnvironment("p")).toEqual({ kind: "invalid" });
    await seed({ current: "p", profiles: { p: profile({ environment: 7 }) } });
    expect(await readStickyEnvironment("p")).toEqual({ kind: "invalid" });
    // ...and it must not stop the server from starting.
    await expect(resolveCredentials()).resolves.toMatchObject({ apiKey: "lp_sec_x" });
  });

  it("a key from SHEEPIT_API_KEY has no profile: no global", async () => {
    await seed({ current: "p", profiles: { p: profile({ environment: "stg" }) } });
    process.env["SHEEPIT_API_KEY"] = "lp_sec_env";
    try {
      expect(await readStickyEnvironment("p")).toEqual({ kind: "none" });
    } finally {
      delete process.env["SHEEPIT_API_KEY"];
    }
  });

  it("🔴 a running server sees a value written after it started, and its removal", async () => {
    await seed({ current: "p", profiles: { p: profile() } });
    const { api } = directoryApi();
    const environments = createEnvironmentResolver(api, {
      sticky: () => readStickyEnvironment("p"),
    });
    expect(await environments.select({}, "all")).toMatchObject({ scope: { kind: "all" } });

    // `sheepit env use dev` in a terminal, after the server is up.
    await seed({ current: "p", profiles: { p: profile({ environment: "dev" }) } });
    expect(await environments.select({}, "all")).toMatchObject({ scope: { send: DEV } });

    await seed({ current: "p", profiles: { p: profile() } });
    expect(await environments.select({}, "all")).toMatchObject({ scope: { kind: "all" } });
  });

  it("write: sets one key, keeps other profiles and unknown fields, mode 0600", async () => {
    await seed({
      current: "p",
      extra_top: { keep: true },
      profiles: { p: profile({ webUrl: "https://w" }), other: profile({ environment: "dev" }) },
    });
    await chmod(file(), 0o644);
    await writeStickyEnvironment("p", "stg");
    const doc = JSON.parse(await readFile(file(), "utf8"));
    expect(doc.profiles.p).toEqual(profile({ webUrl: "https://w", environment: "stg" }));
    expect(doc.profiles.other.environment).toBe("dev");
    expect(doc.extra_top).toEqual({ keep: true });
    expect((await stat(file())).mode & 0o777).toBe(0o600);

    await writeStickyEnvironment("p", undefined);
    const cleared = JSON.parse(await readFile(file(), "utf8"));
    expect(cleared.profiles.p).not.toHaveProperty("environment");
    expect(cleared.profiles.other.environment).toBe("dev");
  });

  it("write re-reads at write time, so a change made since startup survives", async () => {
    await seed({ current: "p", profiles: { p: profile() } });
    await seed({ current: "p", profiles: { p: profile(), added_later: profile() } });
    await writeStickyEnvironment("p", "dev");
    expect(Object.keys(JSON.parse(await readFile(file(), "utf8")).profiles)).toEqual([
      "p",
      "added_later",
    ]);
  });

  it("write refuses a file it cannot parse and leaves it byte-for-byte alone", async () => {
    await seed("{ half a file");
    await expect(writeStickyEnvironment("p", "dev")).rejects.toThrow(/Couldn't read/);
    expect(await readFile(file(), "utf8")).toBe("{ half a file");
  });

  it("🔴 a profile deleted mid-write stays deleted (compare-and-redo before rename)", async () => {
    await seed({
      current: "p",
      profiles: { p: profile(), gone: profile({ apiKey: "lp_sec_live" }) },
    });
    let fired = false;
    // `sheepit logout gone` lands between this writer's read and its rename.
    await writeStickyEnvironment("p", "dev", {
      beforeRename: async () => {
        if (fired) return;
        fired = true;
        await seed({ current: "p", profiles: { p: profile() } });
      },
    });
    const doc = JSON.parse(await readFile(file(), "utf8"));
    expect(Object.keys(doc.profiles)).toEqual(["p"]);
    expect(doc.profiles.p.environment).toBe("dev");
    expect(JSON.stringify(doc)).not.toContain("lp_sec_live");
  });

  it("refuses after repeated concurrent changes and writes nothing", async () => {
    await seed({ current: "p", profiles: { p: profile() } });
    let n = 0;
    await expect(
      writeStickyEnvironment("p", "dev", {
        beforeRename: async () => {
          n += 1;
          await seed({ current: "p", profiles: { p: profile({ webUrl: `https://w${n}` }) } });
        },
      }),
    ).rejects.toThrow(/kept changing/);
    expect(JSON.parse(await readFile(file(), "utf8")).profiles.p).not.toHaveProperty("environment");
    const { readdir } = await import("node:fs/promises");
    expect((await readdir(join(home, ".sheepit"))).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("write tightens the directory to 0700 and sweeps stale temp files, like the CLI", async () => {
    await seed({ current: "p", profiles: { p: profile() } });
    await chmod(join(home, ".sheepit"), 0o755);
    const stale = join(home, ".sheepit", "credentials.json.1.deadbeef.tmp");
    const fresh = join(home, ".sheepit", "credentials.json.2.cafe0123.tmp");
    await writeFile(stale, "x");
    await writeFile(fresh, "x");
    const old = new Date(Date.now() - 120_000);
    await utimes(stale, old, old);
    await writeStickyEnvironment("p", "dev");
    expect((await stat(join(home, ".sheepit"))).mode & 0o777).toBe(0o700);
    await expect(stat(stale)).rejects.toThrow();
    await expect(stat(fresh)).resolves.toBeTruthy();
  });

  it("the sweep removes only our exact temp shape, only regular files, and survives a bad entry", async () => {
    await seed({ current: "p", profiles: { p: profile() } });
    const dir = join(home, ".sheepit");
    const old = new Date(Date.now() - 120_000);
    const bak = join(dir, "credentials.json.bak.tmp");
    const odd = join(dir, "credentials.json.1.dead.tmp");
    const stale = join(dir, "credentials.json.2.deadbeef.tmp");
    const trap = join(dir, "credentials.json.1.00000000.tmp"); // matches the shape, is a directory
    await writeFile(bak, "x");
    await writeFile(odd, "x");
    await writeFile(stale, "x");
    await mkdir(trap);
    for (const f of [bak, odd, stale, trap]) await utimes(f, old, old);
    await writeStickyEnvironment("p", "dev");
    await expect(stat(bak)).resolves.toBeTruthy();
    await expect(stat(odd)).resolves.toBeTruthy();
    await expect(stat(trap)).resolves.toBeTruthy();
    await expect(stat(stale)).rejects.toThrow();
  });

  it("a profile literally named `env` is a saved profile, not service-key mode", async () => {
    await seed({ current: "env", profiles: { env: profile() } });
    const creds = await resolveCredentials();
    expect(creds).toMatchObject({ profileName: "env", source: "file" });
    // index.ts hands the tool the name only when source === "file".
    const real = buildEnvironmentTools({
      environments: createEnvironmentResolver(directoryApi().api),
      profileName: creds.source === "file" ? creds.profileName : undefined,
    }).find((t) => t.name === "environment_use")!;
    const res = await real.handler({ environment: "dev" });
    expect(res.isError).toBeUndefined();
    expect(JSON.parse(await readFile(file(), "utf8")).profiles.env.environment).toBe("dev");
  });

  it("a SHEEPIT_API_KEY server is source 'env' and cannot save a global", async () => {
    process.env["SHEEPIT_API_KEY"] = "lp_sec_env";
    process.env["SHEEPIT_API_URL"] = "https://a.example";
    try {
      const creds = await resolveCredentials();
      expect(creds.source).toBe("env");
    } finally {
      delete process.env["SHEEPIT_API_KEY"];
      delete process.env["SHEEPIT_API_URL"];
    }
    const noProfile = buildEnvironmentTools({
      environments: createEnvironmentResolver(directoryApi().api),
      profileName: undefined,
    }).find((t) => t.name === "environment_use")!;
    expect((await noProfile.handler({ environment: "dev" })).isError).toBe(true);
  });

  it("write refuses an unknown profile", async () => {
    await seed({ current: "p", profiles: { p: profile() } });
    await expect(writeStickyEnvironment("nope", "dev")).rejects.toThrow(/not found/);
  });
});

describe("help: EN and ES say the same thing about environments", () => {
  it("both name the order, the global setter, the release_health exception and the real recovery", async () => {
    const { HELP_BODY_EN } = await import("./help-content-en.js");
    const { HELP_BODY_ES } = await import("./help-content-es.js");
    for (const raw of [HELP_BODY_EN.credentials, HELP_BODY_ES.credentials]) {
      const body = raw.replace(/\s+/g, " ");
      expect(body).toContain("environment_use");
      expect(body).toContain("sheepit env use");
      expect(body).toContain("release_health");
      expect(body).toContain("clear: true");
      expect(body).toContain("Settings → API Keys");
      expect(body).not.toContain("--force");
      expect(body).toContain("campaign_create");
      expect(body).toMatch(/only secret key|única secret key/);
    }
    for (const body of [HELP_BODY_EN.insights, HELP_BODY_ES.insights]) {
      expect(body).toContain("environment_use");
    }
  });
});
